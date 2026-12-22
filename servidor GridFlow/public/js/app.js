// GridFlow Web - Aplicação Principal

class GridFlowApp {
  constructor() {
    this.usuario = null;
    this.colaborador = null;
    this.periodo = null;
    this.empresaSelecionada = null;
    this.historicoAtual = {};
    this.minhasEmpresas = [];
    this.searchTimeout = null;
    this.refreshInterval = null;
    this.currentTab = 'dashboard';
    this.editandoColId = null;
    this.empresaConfigurar = null;
    this.filiais = [];
    this._historicoFiliais = {};
    this._gruposIntegrados = [];
    this._atividadesEmpresa = [];
    this._statusView = 'colaboradores';
    this._statusSearch = '';
    this._statusRegime = '';
    this._statusData = null;
    this._statusColabDetalhe = null;
    this._empresasFixadas = [];
    this._filtroPrazo = '';
  }

  async init() {
    // Verificar login salvo — redireciona para login.html se não houver
    const savedUser = localStorage.getItem('gridflow_user');
    if (!savedUser) {
      window.location.replace('/login');
      return;
    }
    const user = JSON.parse(savedUser);
    // Login salvo antes de existir o passe de sessão: precisa entrar de novo
    if (!user.token) { this.logout(); return; }
    this.token      = user.token;
    this.usuario      = user.nome;
    this.usuarioEmail = (user.email || '').toLowerCase();
    this.contaId    = user.conta_id || null;
    this.colaborador = { id: user.id, nome: user.nome, admin: user.admin, setor: user.setor || '', setores: user.setores || [], encarregado: user.encarregado || 0, setores_acompanha: user.setores_acompanha || [] };
    document.getElementById('current-user').textContent = user.nome;
    // Avatar provisório com inicial — será substituído com foto ao carregar colaboradores
    document.getElementById('user-avatar').textContent = user.nome.charAt(0).toUpperCase();

    // Atalho ADM visível só para o dono do sistema
    if (this.usuarioEmail === 'luizfelipedemc@gmail.com') {
      document.getElementById('nav-adm').style.display = '';
      document.getElementById('nav-adm-divider').style.display = '';
    }

    this.configurarEventos();
    await this.carregarPeriodos();
    await this.verificarConexao();
    await this._sincronizarConfigConta();
    await this.carregarColaboradores(); // renderUserList() atualiza o avatar com a foto real
    this.iniciarAutoRefresh();
    this.iniciarTempo();
    await this.carregarFixadas();
    // Outra aba ou outro computador pode ter mudado a lista
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.carregarFixadas(); });
    await this.carregarMinhasEmpresas();
    await this.renderizarConteudo();
  }

  async verificarConexao() {
    try {
      await this.api('/api/health');
      document.getElementById('status-dot').classList.add('online');
      document.getElementById('status-dot').classList.remove('offline');
    } catch {
      document.getElementById('status-dot').classList.add('offline');
      document.getElementById('status-dot').classList.remove('online');
    }
  }

  async api(endpoint, options = {}) {
    const url = CONFIG.API_URL + endpoint;
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (this.token) headers['Authorization'] = 'Bearer ' + this.token;
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) this.logout();
    if (!res.ok) {
      let msg = `Erro ${res.status}`;
      try { const j = await res.json(); if (j && j.erro) msg = j.erro; } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  // ── Colaboradores (seleção de usuário) ───────────────────────────────────
  async carregarColaboradores() {
    try {
      const cols = await this.api('/api/colaboradores');
      this.renderUserList(cols);
    } catch (e) { console.error(e); }
  }

  _atualizarAvatarSidebar(nome, foto) {
    const av = document.getElementById('user-avatar');
    if (!av) return;
    if (foto) {
      av.innerHTML = `<img src="${foto}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`;
    } else {
      av.innerHTML = '';
      av.textContent = nome.charAt(0).toUpperCase();
    }
  }

  renderUserList(cols) {
    // Atualiza avatar da sidebar para o usuário atual
    const meCol = cols.find(c => c.id === this.colaborador?.id);
    if (meCol) this._atualizarAvatarSidebar(meCol.nome, meCol.foto || '');

    const container = document.getElementById('user-list');
    container.innerHTML = cols.filter(c => c.ativo).map(col => `
      <div class="user-list-item" data-id="${col.id}" data-nome="${col.nome}" data-foto="${col.foto || ''}">
        <div class="user-avatar">
          ${col.foto
            ? `<img src="${col.foto}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
            : col.nome.charAt(0).toUpperCase()}
        </div>
        <div>
          <div style="font-weight:600">${col.nome}</div>
          <div style="font-size:0.75rem;color:#718096">${col.funcao || 'Usuário'}</div>
          ${col.email ? `<div style="font-size:0.7rem;color:#a0aec0">${col.email}</div>` : ''}
        </div>
      </div>`).join('');
    container.querySelectorAll('.user-list-item').forEach(item =>
      item.addEventListener('click', () => this.selecionarUsuario(item)));
  }

  async selecionarUsuario(item) {
    this.usuario = item.dataset.nome;
    this.colaborador = { id: parseInt(item.dataset.id), nome: item.dataset.nome };
    document.getElementById('current-user').textContent = this.usuario;
    this._atualizarAvatarSidebar(item.dataset.nome, item.dataset.foto || '');
    this.closeUserModal();
    this._receberTempo([]);
    this.carregarTempo();
    await this.carregarMinhasEmpresas();
    await this.renderizarConteudo();
  }

  async carregarMinhasEmpresas() {
    try {
      const col = await this.api(`/api/colaboradores/${this.colaborador.id}`);
      this.colaborador = col;
      this.minhasEmpresas = col.empresas || [];
    } catch { this.minhasEmpresas = []; }
  }

  openUserModal() { document.getElementById('user-modal').classList.add('show'); }
  closeUserModal() { document.getElementById('user-modal').classList.remove('show'); }
  logout() {
    localStorage.removeItem('gridflow_user');
    window.location.replace('/login');
  }

  // ── Períodos ──────────────────────────────────────────────────────────────
  _getAnos() {
    try {
      const saved = localStorage.getItem('gridflow_anos');
      if (saved) return JSON.parse(saved);
    } catch {}
    return [new Date().getFullYear()];
  }

  _saveAnos(anos) {
    localStorage.setItem('gridflow_anos', JSON.stringify(anos));
  }

  _periodosPorAno(ano) {
    const ps = [];
    for (let m = 12; m >= 1; m--) ps.push(String(m).padStart(2, '0') + '/' + ano);
    return ps;
  }

  async carregarPeriodos() {
    this._anos = this._getAnos();
    this._anoAtivo = this._anos[0];

    const savedPeriodo = localStorage.getItem('gridflow_periodo');
    if (savedPeriodo) {
      const anoSalvo = parseInt(savedPeriodo.split('/')[1]);
      if (!isNaN(anoSalvo)) {
        if (!this._anos.includes(anoSalvo)) {
          this._anos = [...this._anos, anoSalvo].sort((a, b) => b - a);
          this._saveAnos(this._anos);
        }
        this.periodo = savedPeriodo;
        this._anoAtivo = anoSalvo;
      } else {
        this.periodo = this.obterPeriodoAtual();
        localStorage.setItem('gridflow_periodo', this.periodo);
      }
    } else {
      this.periodo = this.obterPeriodoAtual();
      localStorage.setItem('gridflow_periodo', this.periodo);
    }

    this._periodos = this._anos.flatMap(a => this._periodosPorAno(a));
    this.renderPeriodoDropdown();
  }

  obterPeriodoAtual() {
    const d = new Date();
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
  }

  renderPeriodoDropdown() {
    const dropdown = document.getElementById('periodo-dropdown');
    const anos = [...this._anos].sort((a, b) => b - a);
    const sel  = this._periodosSelecionados || new Set();
    const nSel = sel.size;
    const rolagem = dropdown.querySelector('.periodo-lista')?.scrollTop || 0;

    dropdown.innerHTML = `
      <div style="padding:7px 12px 6px;border-bottom:1px solid #edf2f7;display:flex;align-items:center;justify-content:space-between">
        <span style="font-size:0.68rem;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:#a0aec0">Exercício</span>
        <div style="display:flex;align-items:center;gap:6px">
          <button id="btn-add-ano" title="Adicionar ano"
            style="background:#ebf8ff;border:1px solid #bee3f8;color:#2b6cb0;border-radius:6px;padding:1px 9px;font-size:0.76rem;font-weight:700;cursor:pointer;line-height:1.6">+ Ano</button>
        </div>
      </div>
      <div style="padding:5px 12px;font-size:0.7rem;line-height:1.4;color:#718096;background:#f7fafc;border-bottom:1px solid #edf2f7">
        Clique no mês para abrir.<br>Marque as caixas para preencher vários.
      </div>
      <div class="periodo-lista" style="max-height:320px;overflow-y:auto">
        ${anos.map(ano => {
          const ativo = this._anoAtivo === ano;
          return `
          <div class="ano-bloco" data-ano="${ano}">
            <div class="ano-header" data-ano="${ano}"
              style="display:flex;align-items:center;padding:7px 12px;cursor:pointer;background:#f8fafc;border-bottom:1px solid #edf2f7;user-select:none">
              <span style="font-size:0.8rem;font-weight:700;color:#2d3748;flex:1">${ano}</span>
              <span style="font-size:0.6rem;color:#a0aec0;margin-right:8px">${ativo ? '▼' : '▶'}</span>
              <button class="btn-del-ano" data-ano="${ano}" title="Remover ${ano}"
                style="background:none;border:none;color:#fc8181;font-size:1rem;cursor:pointer;padding:0 2px;line-height:1;font-weight:700">×</button>
            </div>
            ${ativo ? `
            <div>
              ${this._periodosPorAno(ano).map(p => {
                const isSel   = sel.has(p);
                const isAtivo = p === this.periodo;
                return `
                <div class="dropdown-item ${isAtivo ? 'active' : ''} ${isSel ? 'selecionado' : ''}"
                  style="display:flex;align-items:center;gap:8px;cursor:pointer;padding:0 14px 0 0"
                  data-value="${p}">
                  <label class="periodo-check" title="Marcar ${p} para preencher"><input type="checkbox" ${isSel ? 'checked' : ''}></label>
                  <span style="flex:1">${p}</span>
                  ${isAtivo ? '<span style="width:7px;height:7px;border-radius:50%;background:#3498db;flex-shrink:0"></span>'
                           : ''}
                </div>`;
              }).join('')}
            </div>` : ''}
          </div>`;
        }).join('')}
      </div>
      ${nSel > 0 ? `
      <div style="display:flex;gap:6px;padding:8px 12px;border-top:1px solid #edf2f7">
        <button id="btn-periodo-limpar" class="btn btn-secondary btn-sm">Limpar</button>
        <button id="btn-periodo-preencher" class="btn btn-primary btn-sm" style="flex:1;justify-content:center">Preencher ${nSel} ${nSel === 1 ? 'mês' : 'meses'}</button>
      </div>` : ''}`;
    dropdown.querySelector('.periodo-lista').scrollTop = rolagem;

    document.getElementById('btn-periodo-limpar')?.addEventListener('click', e => {
      e.stopPropagation();
      this._periodosSelecionados.clear();
      this.renderPeriodoDropdown();
    });
    document.getElementById('btn-periodo-preencher')?.addEventListener('click', e => {
      e.stopPropagation();
      this._abrirModalPreencher([...this._periodosSelecionados]);
    });

    document.getElementById('periodo-display').textContent = this.periodo;

    dropdown.querySelectorAll('.dropdown-item[data-value]').forEach(item => {
      item.addEventListener('click', e => {
        const p = item.dataset.value;
        const naCaixa = !!e.target.closest('.periodo-check');

        if (e.ctrlKey || e.metaKey || (naCaixa && !e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          if (!this._periodosSelecionados) this._periodosSelecionados = new Set();
          if (this._periodosSelecionados.has(p)) this._periodosSelecionados.delete(p);
          else { this._periodosSelecionados.add(p); this._ultimoPeriodoClicado = p; }
          this.renderPeriodoDropdown();
          return;
        }

        if (e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          if (!this._periodosSelecionados) this._periodosSelecionados = new Set();
          // Se nenhuma seleção iniciada, ancora no período que está sendo visualizado
          const anchor = this._periodosSelecionados.size === 0
            ? this.periodo
            : (this._ultimoPeriodoClicado || this.periodo);
          const all = [...this._anos].sort((a, b) => b - a).flatMap(a => this._periodosPorAno(a));
          const i1  = all.indexOf(anchor);
          const i2  = all.indexOf(p);
          if (i1 !== -1 && i2 !== -1) {
            const [from, to] = i1 < i2 ? [i1, i2] : [i2, i1];
            for (let i = from; i <= to; i++) this._periodosSelecionados.add(all[i]);
          }
          this.renderPeriodoDropdown();
          return;
        }

        // clique normal: limpa seleção e muda período
        if (this._periodosSelecionados) this._periodosSelecionados.clear();
        this._ultimoPeriodoClicado = p;
        this.periodo = p;
        localStorage.setItem('gridflow_periodo', this.periodo);
        document.getElementById('periodo-display').textContent = this.periodo;
        dropdown.classList.remove('show');
        this.atualizarConteudo();
      });
      item.addEventListener('contextmenu', e => {
        e.preventDefault();
        e.stopPropagation();
        const sel = this._periodosSelecionados;
        this._abrirModalPreencher(sel?.size ? [...sel] : [item.dataset.value]);
      });
    });

    dropdown.querySelectorAll('.ano-header').forEach(header => {
      header.addEventListener('click', e => {
        if (e.target.closest('.btn-del-ano')) return;
        e.stopPropagation();
        const ano = parseInt(header.dataset.ano);
        this._anoAtivo = this._anoAtivo === ano ? null : ano;
        this.renderPeriodoDropdown();
      });
    });

    dropdown.querySelectorAll('.btn-del-ano').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const ano = parseInt(btn.dataset.ano);
        if (this._anos.length === 1) { alert('É necessário manter ao menos um ano.'); return; }
        if (!confirm(`Remover o ano ${ano} da lista de períodos?`)) return;
        this._anos = this._anos.filter(a => a !== ano);
        this._saveAnos(this._anos);
        this._periodos = this._anos.flatMap(a => this._periodosPorAno(a));
        if (this._anoAtivo === ano) this._anoAtivo = this._anos[0];
        if (this.periodo && this.periodo.endsWith('/' + ano)) {
          this.periodo = this.obterPeriodoAtual();
          if (!this._periodos.includes(this.periodo)) this.periodo = this._periodosPorAno(this._anos[0])[0];
          localStorage.setItem('gridflow_periodo', this.periodo);
          document.getElementById('periodo-display').textContent = this.periodo;
          dropdown.classList.remove('show');
          this.atualizarConteudo();
        }
        this.renderPeriodoDropdown();
      });
    });

    document.getElementById('btn-add-ano')?.addEventListener('click', e => {
      e.stopPropagation();
      const anoStr = prompt('Digite o ano que deseja adicionar (ex: 2025):');
      if (!anoStr) return;
      const ano = parseInt(anoStr.trim());
      if (isNaN(ano) || ano < 2000 || ano > 2099) { alert('Ano inválido. Use um valor entre 2000 e 2099.'); return; }
      if (this._anos.includes(ano)) { alert(`O ano ${ano} já está na lista.`); return; }
      this._anos = [...this._anos, ano].sort((a, b) => b - a);
      this._saveAnos(this._anos);
      this._periodos = this._anos.flatMap(a => this._periodosPorAno(a));
      this._anoAtivo = ano;
      this.renderPeriodoDropdown();
    });
  }

  // ── Navegação ─────────────────────────────────────────────────────────────
  configurarEventos() {
    document.getElementById('sidebar-toggle').addEventListener('click', () =>
      document.getElementById('app-sidebar').classList.toggle('collapsed'));
    document.getElementById('user-switch').addEventListener('click', () => this.openUserModal());
    document.getElementById('btn-periodo').addEventListener('click', e => {
      e.stopPropagation();
      const dd = document.getElementById('periodo-dropdown');
      const abrindo = !dd.classList.contains('show');
      if (abrindo) this.renderPeriodoDropdown();
      dd.classList.toggle('show');
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#periodo-dropdown') && !e.target.closest('#btn-periodo'))
        document.getElementById('periodo-dropdown').classList.remove('show');
    });
    document.querySelectorAll('.nav-item').forEach(item =>
      item.addEventListener('click', () => { if (item.dataset.tab) this.mudarTab(item.dataset.tab); }));

    document.getElementById('nav-adm')?.addEventListener('click', () => this._abrirControleAdm());

    this._initModalPreencher();
  }

  mudarTab(tab) {
    this.currentTab = tab;
    document.querySelectorAll('.nav-item').forEach(i => i.classList.toggle('active', i.dataset.tab === tab));
    const titles = { dashboard:'Checklist', atividades:'Gerenciador de Atividades',
      configurar:'Configurar Empresa', empresas:'Gerenciador de Empresas',
      colaboradores:'Colaboradores', status:'Status Geral', relatorio:'Relatórios',
      mensagens:'Mensagens & Emails' };
    document.getElementById('topbar-title').textContent = titles[tab] || tab;
    this.renderizarConteudo();
  }

  // O preenchimento automático do navegador às vezes põe o email de login numa busca; desfaz isso
  _limparAutopreenchimento() {
    const meu = (this.usuarioEmail || '').toLowerCase();
    if (!meu) return;
    const limpar = () => document.querySelectorAll('#app-content input[type="text"], #app-content input[type="search"], #app-content input:not([type])').forEach(i => {
      if (i.value.trim().toLowerCase() === meu && document.activeElement !== i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    [150, 600, 1500].forEach(ms => setTimeout(limpar, ms));
  }

  async renderizarConteudo() {
    this._limparAutopreenchimento();
    const content = document.getElementById('app-content');
    switch (this.currentTab) {
      case 'dashboard':
        content.innerHTML = await this.renderDashboard();
        this.configurarEventosDashboard();
        break;
      case 'atividades':
        content.innerHTML = await this.renderAtividades();
        this.configurarEventosAtividades();
        break;
      case 'empresas':
        content.innerHTML = await this.renderEmpresas();
        this.configurarEventosEmpresas();
        break;
      case 'colaboradores':
        content.innerHTML = await this.renderColaboradores();
        this.configurarEventosColaboradores();
        break;
      case 'configurar':
        content.innerHTML = this.renderConfigurar();
        this.configurarEventosConfigurar();
        break;
      case 'status':
        this._statusSearch = '';
        content.innerHTML = this._renderStatusShell();
        this._configurarEventosStatus();
        await this._carregarStatus();
        break;
      case 'relatorio':
        content.innerHTML = this._renderRelatorioShell();
        this._configurarEventosRelatorio();
        await this._abrirSubtabRelatorio(this._relatorioSubtab);
        break;
      case 'mensagens':
        content.innerHTML = this._renderMensagensShell();
        this._configurarEventosMensagens();
        await this._carregarTemplates();
        await this._carregarHistoricoEmails();
        break;
    }
  }

  async atualizarConteudo() {
    if (this.currentTab === 'dashboard' && this.empresaSelecionada) {
      // Atualiza apenas os labels de período visíveis no DOM
      document.querySelectorAll('[data-periodo-label]').forEach(el => el.textContent = this.periodo);
      this._renderTempoBar();
      // Recarrega dados para o novo período sem destruir a empresa selecionada
      await Promise.all([this.carregarAtividades(), this.carregarHistorico(), this.carregarNota(), this._recarregarFiliaisPeriodo()]);
    } else {
      await this.renderizarConteudo();
    }
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────
  async renderDashboard() {
    return `
      <div class="dashboard-grid">
        <div class="col-left">
          <div class="card">
            <h3 style="margin:0 0 10px">Buscar Empresa</h3>
            <div class="search-box" style="position:relative">
              <span class="search-icon" style="display:flex;align-items:center"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg></span>
              <input type="text" id="db-search-input" placeholder="Nome, CNPJ ou código..." autocomplete="off">
              <div class="search-results" id="db-search-results"></div>
            </div>
          </div>
          ${this.minhasEmpresas.length ? `
          <div class="card">
            <h3>Minhas Empresas</h3>
            <div id="db-minhas-empresas">
              ${this.minhasEmpresas.map(e => `
                <div class="minha-empresa-item" data-id="${e.id}">
                  <div class="minha-empresa-item-icon">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
                  </div>
                  <div class="minha-empresa-info">
                    <div class="minha-empresa-nome">${e.nome}</div>
                    ${e.codigo_interno || e.cnpj ? `<div class="minha-empresa-cod">${e.codigo_interno || e.cnpj}</div>` : ''}
                  </div>
                  ${e.codigo_interno ? `<span class="minha-empresa-badge">${e.codigo_interno}</span>` : ''}
                </div>`).join('')}
            </div>
          </div>` : ''}
          ${this._empresasFixadas.length ? `
          <div class="card" id="db-fixadas-card">
            <h3>Empresas Buscadas</h3>
            <div id="db-fixadas-lista">
              ${this._empresasFixadas.map(e => `
                <div class="minha-empresa-item empresa-fixada-item" data-id="${e.id}" style="position:relative;padding-right:32px">
                  <div class="minha-empresa-item-icon">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                  </div>
                  <div class="minha-empresa-info">
                    <div class="minha-empresa-nome">${e.nome}</div>
                    ${e.codigo_interno || e.cnpj ? `<div class="minha-empresa-cod">${e.codigo_interno || e.cnpj}</div>` : ''}
                  </div>
                  <button class="btn-remover-fixada" data-id="${e.id}" title="Remover da lista"
                    style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#cbd5e0;font-size:1.2rem;line-height:1;padding:2px 6px;border-radius:4px">×</button>
                </div>`).join('')}
            </div>
          </div>` : ''}
          <div class="card" id="db-empresa-card">
            <h3>Empresa Selecionada</h3>
            <div id="db-empresa-info">
              <div class="empresa-info-empty">${this.minhasEmpresas.length ? 'Clique em uma das suas empresas' : 'Busque e selecione uma empresa'}</div>
            </div>
          </div>
          <div class="card" id="db-notas-card" style="display:none">
            <h3 style="margin:0 0 10px">Anotações — <span data-periodo-label style="color:var(--brand);font-weight:700">${this.periodo}</span></h3>
            <div id="db-notas-lista"></div>
            <div class="nota-nova-section">
              <div class="nota-nova-label">Nova anotação</div>
              <input id="db-nota-assunto" type="text" placeholder="Assunto (ex: Pendência SPED, Revisão DRE...)"
                style="width:100%;padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;margin-bottom:8px;box-sizing:border-box">
              <textarea id="db-nota-texto" rows="3" placeholder="Registre aqui pendências, observações ou lembretes..."></textarea>
              <div id="db-nota-anexos-preview" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;min-height:0"></div>
              <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
                <button class="btn btn-primary btn-sm" id="db-nota-salvar">+ Adicionar</button>
                <label style="display:inline-flex;align-items:center;gap:5px;padding:5px 12px;background:#f0f4ff;border:1px solid #c7d7ff;border-radius:7px;cursor:pointer;font-size:0.78rem;font-weight:600;color:#2563eb">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                  Anexar
                  <input type="file" id="db-nota-file" accept="image/*,.pdf" multiple style="display:none">
                </label>
                <span id="db-nota-status" style="font-size:0.75rem;color:#718096"></span>
              </div>
            </div>
          </div>
        </div>
        <div class="col-right" id="db-col-right">
          <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;min-height:320px;gap:14px;color:#a0aec0;text-align:center;padding:40px 20px">
            <div style="font-size:3rem;line-height:1">🏢</div>
            <div style="font-size:1rem;font-weight:700;color:#4a5568">Nenhuma empresa selecionada</div>
            <div style="font-size:0.85rem;color:#a0aec0;max-width:260px;line-height:1.5">
              Escolha uma empresa na lista ao lado para visualizar e preencher as atividades do período.
            </div>
          </div>
        </div>
      </div>`;
  }

  configurarEventosDashboard() {
    const input = document.getElementById('db-search-input');
    if (input) {
      input.addEventListener('input', () => {
        clearTimeout(this.searchTimeout);
        const q = input.value.trim();
        if (q.length < 2) { document.getElementById('db-search-results').classList.remove('show'); return; }
        this.searchTimeout = setTimeout(() => this.buscarEmpresas(q), 300);
      });
    }
    document.addEventListener('click', e => {
      if (!e.target.closest('.search-box')) document.getElementById('db-search-results')?.classList.remove('show');
    });
    document.querySelectorAll('.minha-empresa-item:not(.empresa-fixada-item)').forEach(el => {
      el.addEventListener('click', async () => {
        document.querySelectorAll('.minha-empresa-item').forEach(i => i.classList.remove('ativa'));
        el.classList.add('ativa');
        await this.selecionarEmpresa(this.minhasEmpresas.find(e => e.id == el.dataset.id));
      });
    });
    this._configurarEventosFixadas();

    if (this.empresaSelecionada) {
      const id = this.empresaSelecionada.id;
      document.querySelectorAll('.minha-empresa-item, .empresa-fixada-item').forEach(el => {
        if (el.dataset.id == id) el.classList.add('ativa');
      });
      this.selecionarEmpresa(this.empresaSelecionada);
    }

    document.getElementById('db-nota-salvar')?.addEventListener('click', () => this.salvarNota());
    document.getElementById('db-nota-file')?.addEventListener('change', e => {
      this._notaAnexosPending = this._notaAnexosPending || [];
      Array.from(e.target.files).forEach(f => this._notaAnexosPending.push(f));
      e.target.value = '';
      this._atualizarPreviewNota();
    });
  }

  async buscarEmpresas(q) {
    try {
      const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
      const results = document.getElementById('db-search-results');
      if (!lista.length) {
        results.innerHTML = '<div class="search-result-item"><div class="result-nome">Nenhuma empresa encontrada</div></div>';
      } else {
        results.innerHTML = lista.map(e => `
          <div class="search-result-item" data-id="${e.id}">
            <div class="result-nome">${e.nome}</div>
            <div class="result-info">${e.cnpj || ''} ${e.codigo_interno ? '• ' + e.codigo_interno : ''}</div>
          </div>`).join('');
        results.querySelectorAll('.search-result-item').forEach(item => {
          item.addEventListener('click', async () => {
            const empresa = lista.find(e => e.id == item.dataset.id);
            await this.selecionarEmpresa(empresa);
            if (!this.minhasEmpresas.some(e => e.id == empresa.id) &&
                !this._empresasFixadas.some(e => e.id == empresa.id)) {
              this._empresasFixadas.push(empresa);
              this._alterarFixada('/api/fixadas', { method: 'POST', body: JSON.stringify({ empresa_id: empresa.id }) });
              this._atualizarListaFixadas();
            }
            document.querySelectorAll('.minha-empresa-item, .empresa-fixada-item').forEach(i => i.classList.remove('ativa'));
            document.querySelector(`.empresa-fixada-item[data-id="${empresa.id}"]`)?.classList.add('ativa');
            results.classList.remove('show');
            document.getElementById('db-search-input').value = '';
          });
        });
      }
      results.classList.add('show');
    } catch (e) { console.error(e); }
  }

  async selecionarEmpresa(empresa) {
    this.empresaSelecionada = empresa;
    this._filtroPrazo = '';
    this._filtroPrazoFiliais = '';
    try { this.filiais = await this.api(`/api/empresas/${empresa.id}/filiais`); }
    catch { this.filiais = []; }
    if (this.empresaSelecionada !== empresa) return; // removida ou trocada enquanto carregava

    const infoEl = document.getElementById('db-empresa-info');
    const notasEl = document.getElementById('db-notas-card');
    if (infoEl) infoEl.innerHTML = `
      <div class="empresa-nome">${empresa.nome}</div>
      <div class="empresa-badges">
        ${empresa.cnpj ? `<span class="badge badge-blue">${empresa.cnpj}</span>` : ''}
        ${empresa.codigo_interno ? `<span class="badge badge-green">${empresa.codigo_interno}</span>` : ''}
      </div>`;
    if (notasEl) notasEl.style.display = 'block';

    const colRight = document.getElementById('db-col-right');
    if (!colRight) return;

    const barraTempo = '<div class="card" id="tempo-bar"></div>';
    if (this.filiais.length > 0) {
      try { this._gruposIntegrados = await this.api(`/api/empresas/${empresa.id}/grupos-integrados`); }
      catch { this._gruposIntegrados = []; }

      // Layout: atividades da matriz em cima + filiais + histórico
      colRight.innerHTML = barraTempo + `
        <div class="card" style="margin-bottom:16px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
            <h3 style="margin:0">✅ Atividades</h3>
            <div style="display:flex;align-items:center;gap:8px">
              <span data-periodo-label style="font-size:0.78rem;font-weight:600;color:#3498db;background:#ebf8ff;padding:3px 10px;border-radius:20px">📅 ${this.periodo}</span>
              <button id="btn-resetar-checklist" style="font-size:0.75rem;padding:3px 10px;background:#fff5f5;border:1px solid #fed7d7;border-radius:20px;color:#c53030;cursor:pointer;font-weight:600">🔄 Resetar</button>
            </div>
          </div>
          <div id="db-prazo-filter"></div>
          <div id="db-atividades-container"><div class="loading"></div></div>
        </div>
        <div id="db-filiais-section"><div class="loading">Carregando filiais...</div></div>
        <div class="card" style="margin-top:16px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
            <h3 style="margin:0">📋 Histórico — <span data-periodo-label style="color:#3498db">${this.periodo}</span></h3>
            <span class="sync-info">Auto-atualiza a cada 5s</span>
          </div>
          <div id="db-historico-lista"><div class="historico-vazio">Nenhum registro neste período</div></div>
        </div>`;
      this._renderTempoBar();

      // Carrega atividades da matriz + filiais + histórico em paralelo
      const [filialHtml] = await Promise.all([
        this.renderFiliais(empresa),
        this.carregarAtividades(),
        this.carregarHistorico()
      ]);

      const filiaisEl = document.getElementById('db-filiais-section');
      if (filiaisEl) {
        filiaisEl.innerHTML = filialHtml;
        this.configurarEventosFiliais(empresa.id);
      }
    } else {
      this._gruposIntegrados = [];
      colRight.innerHTML = barraTempo + this._renderColRightNormal();
      this._renderTempoBar();
      await Promise.all([this.carregarAtividades(), this.carregarHistorico()]);
    }
    await this.carregarNota();
    this._configurarBtnReset();
  }

  // A lista fica na conta da pessoa, e não no navegador: vale em qualquer aba ou computador.
  // Cada alteração envia só a empresa adicionada ou removida, para uma aba antiga não regravar a lista inteira.
  async carregarFixadas() {
    try {
      await this._filaFixadas;
      let r = await this.api('/api/fixadas');
      if (!r.salvo) {
        // Primeira vez: traz a lista que existia só neste navegador
        let antigas = [];
        try { antigas = JSON.parse(localStorage.getItem('gridflow_fixadas_' + (this.contaId || 'default')) || '[]'); } catch {}
        for (const e of antigas) {
          try { await this.api('/api/fixadas', { method: 'POST', body: JSON.stringify({ empresa_id: e.id }) }); } catch {}
        }
        if (antigas.length) r = await this.api('/api/fixadas');
      }
      const mudou = r.empresas.map(e => e.id).join() !== this._empresasFixadas.map(e => e.id).join();
      this._empresasFixadas = r.empresas;
      if (mudou) this._atualizarListaFixadas();
    } catch (e) { console.error('[Empresas buscadas]', e.message); }
  }
  _alterarFixada(endpoint, options) {
    this._filaFixadas = Promise.resolve(this._filaFixadas).then(() => this.api(endpoint, options)).catch(e => {
      alert(e.message);
      setTimeout(() => this.carregarFixadas());
    });
  }

  _atualizarListaFixadas() {
    const col = document.querySelector('.col-left');
    if (!col) return;
    const existing = document.getElementById('db-fixadas-card');
    if (existing) existing.remove();
    if (!this._empresasFixadas.length) return;
    const ref = document.getElementById('db-minhas-empresas')?.closest('.card') ||
                col.querySelector('.search-box')?.closest('.card');
    if (!ref) return;
    const div = document.createElement('div');
    div.className = 'card';
    div.id = 'db-fixadas-card';
    div.innerHTML = `
      <h3>Empresas Buscadas</h3>
      <div id="db-fixadas-lista">
        ${this._empresasFixadas.map(e => `
          <div class="minha-empresa-item empresa-fixada-item ${this.empresaSelecionada?.id === e.id ? 'ativa' : ''}" data-id="${e.id}" style="position:relative;padding-right:32px">
            <div class="minha-empresa-item-icon">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </div>
            <div class="minha-empresa-info">
              <div class="minha-empresa-nome">${e.nome}</div>
              ${e.codigo_interno || e.cnpj ? `<div class="minha-empresa-cod">${e.codigo_interno || e.cnpj}</div>` : ''}
            </div>
            <button class="btn-remover-fixada" data-id="${e.id}" title="Remover da lista"
              style="position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;cursor:pointer;color:#cbd5e0;font-size:1.2rem;line-height:1;padding:2px 6px;border-radius:4px">×</button>
          </div>`).join('')}
      </div>`;
    ref.insertAdjacentElement('afterend', div);
    this._configurarEventosFixadas();
  }

  _configurarEventosFixadas() {
    document.querySelectorAll('.empresa-fixada-item').forEach(el => {
      el.addEventListener('click', async e => {
        if (e.target.closest('.btn-remover-fixada')) return;
        document.querySelectorAll('.minha-empresa-item, .empresa-fixada-item').forEach(i => i.classList.remove('ativa'));
        el.classList.add('ativa');
        const empresa = this._empresasFixadas.find(ef => ef.id == el.dataset.id);
        if (empresa) await this.selecionarEmpresa(empresa);
      });
    });
    document.querySelectorAll('.btn-remover-fixada').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = parseInt(btn.dataset.id);
        this._empresasFixadas = this._empresasFixadas.filter(ef => ef.id !== id);
        this._alterarFixada(`/api/fixadas/${id}`, { method: 'DELETE' });
        if (this.empresaSelecionada?.id === id) {
          this.empresaSelecionada = null;
          const infoEl = document.getElementById('db-empresa-info');
          if (infoEl) infoEl.innerHTML = `<div class="empresa-info-empty">${this.minhasEmpresas.length ? 'Clique em uma das suas empresas' : 'Busque e selecione uma empresa'}</div>`;
          const notasCard = document.getElementById('db-notas-card');
          if (notasCard) notasCard.style.display = 'none';
          const colRight = document.getElementById('db-col-right');
          if (colRight) colRight.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;min-height:320px;gap:14px;color:#a0aec0;text-align:center;padding:40px 20px">
              <div style="font-size:3rem;line-height:1">🏢</div>
              <div style="font-size:1rem;font-weight:700;color:#4a5568">Nenhuma empresa selecionada</div>
              <div style="font-size:0.85rem;color:#a0aec0;max-width:260px;line-height:1.5">Escolha uma empresa na lista ao lado para visualizar e preencher as atividades do período.</div>
            </div>`;
        }
        this._atualizarListaFixadas();
      });
    });
  }

  _configurarBtnReset() {
    const btn = document.getElementById('btn-resetar-checklist');
    if (!btn || !this.empresaSelecionada) return;
    btn.addEventListener('click', () => this._abrirModalReset());
  }

  _abrirModalReset() {
    const empresa = this.empresaSelecionada;
    if (!empresa) return;
    document.getElementById('reset-empresa-nome').textContent = empresa.nome;
    document.getElementById('reset-periodo-nome').textContent = this.periodo;
    document.getElementById('reset-grupos-area').style.display = 'none';

    const modal = document.getElementById('modal-reset');
    modal.classList.add('show');

    const btnTudo = document.getElementById('btn-reset-tudo');
    const btnGrupoToggle = document.getElementById('btn-reset-grupo-toggle');
    const btnGruposConfirmar = document.getElementById('btn-reset-grupos-confirmar');
    const closeBtn = document.getElementById('btn-modal-reset-close');

    const close = () => modal.classList.remove('show');
    closeBtn.onclick = close;
    modal.onclick = e => { if (e.target === modal) close(); };

    btnTudo.onclick = async () => {
      if (!confirm(`Resetar TODAS as atividades de ${empresa.nome} no período ${this.periodo}? Esta ação não pode ser desfeita.`)) return;
      try {
        await this.api('/api/historico/reset', {
          method: 'DELETE',
          body: JSON.stringify({ empresa_id: empresa.id, periodo: this.periodo })
        });
        close();
        await Promise.all([this.carregarAtividades(), this.carregarHistorico()]);
      } catch (e) { alert('Erro ao resetar: ' + e.message); }
    };

    btnGrupoToggle.onclick = () => {
      const area = document.getElementById('reset-grupos-area');
      if (area.style.display === 'none') {
        const grupos = [...new Set((this._atividadesEmpresa || []).filter(a => a.habilitada).map(a => a.grupo || 'Geral'))];
        const lista = document.getElementById('reset-grupos-lista');
        lista.innerHTML = grupos.map(g => `
          <label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer">
            <input type="checkbox" value="${g}" style="width:15px;height:15px;cursor:pointer">
            <span style="font-size:0.85rem;font-weight:600;color:#2d3748">${g}</span>
          </label>`).join('');
        area.style.display = 'block';
      } else {
        area.style.display = 'none';
      }
    };

    btnGruposConfirmar.onclick = async () => {
      const checks = document.querySelectorAll('#reset-grupos-lista input[type=checkbox]:checked');
      const grupos = [...checks].map(c => c.value);
      if (!grupos.length) { alert('Selecione ao menos um grupo.'); return; }
      if (!confirm(`Resetar os grupos [${grupos.join(', ')}] de ${empresa.nome} no período ${this.periodo}?`)) return;
      try {
        await this.api('/api/historico/reset', {
          method: 'DELETE',
          body: JSON.stringify({ empresa_id: empresa.id, periodo: this.periodo, grupos })
        });
        close();
        await Promise.all([this.carregarAtividades(), this.carregarHistorico()]);
      } catch (e) { alert('Erro ao resetar grupos: ' + e.message); }
    };
  }

  _renderColRightNormal() {
    return `
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
          <h3 style="margin:0">Atividades</h3>
          <div style="display:flex;align-items:center;gap:8px">
            <span data-periodo-label style="font-size:0.76rem;font-weight:600;color:var(--brand);background:var(--brand-light);padding:3px 10px;border-radius:20px;border:1px solid #bfdbfe">${this.periodo}</span>
            <button id="btn-resetar-checklist" style="font-size:0.75rem;padding:3px 10px;background:#fef2f2;border:1px solid #fecaca;border-radius:20px;color:#b91c1c;cursor:pointer;font-weight:600;font-family:inherit">Resetar</button>
          </div>
        </div>
        <div id="db-prazo-filter"></div>
        <div id="db-atividades-container"><div class="loading"></div></div>
      </div>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <h3 style="margin:0">Histórico — <span data-periodo-label style="color:var(--brand);font-weight:700">${this.periodo}</span></h3>
          <span class="sync-info">Atualiza a cada 5s</span>
        </div>
        <div id="db-historico-lista"><div class="historico-vazio">Nenhum registro neste período</div></div>
      </div>`;
  }

  async carregarAtividades() {
    if (!this.empresaSelecionada) return;
    const container = document.getElementById('db-atividades-container');
    if (!container) return;
    try {
      const empresaId = this.empresaSelecionada.id;
      const [atividades, historico] = await Promise.all([
        this.api(`/api/empresas/${empresaId}/atividades`),
        this.api(`/api/historico?empresa_id=${empresaId}&periodo=${encodeURIComponent(this.periodo)}`)
      ]);

      this._atividadesEmpresa = atividades;

      // Histórico do período atual (base)
      this.historicoAtual = {};
      historico.forEach(h => { this.historicoAtual[h.atividade_id] = h; });

      const habilitadas = atividades.filter(a => a.habilitada);
      const grupos = {};
      habilitadas.forEach(a => { (grupos[a.grupo || 'Geral'] = grupos[a.grupo || 'Geral'] || []).push(a); });

      // Mostra só os grupos dos setores que o perfil em uso enxerga (grupo sem setor aparece para todos).
      // O servidor já filtra pela pessoa logada; aqui vale para o administrador usando outro perfil.
      const cfg = this._carregarGruposConfig();
      const visao = this._visaoSetores();
      if (visao) {
        Object.keys(grupos).forEach(g => {
          const gSetor = (cfg[g]?.setor || '').trim().toLowerCase();
          if (gSetor && !visao.has(gSetor)) delete grupos[g];
        });
      }

      // Atividades Anuais: buscar histórico de qualquer mês do ano corrente
      // Considera exceções de prazo por regime tributário da empresa
      const regimesCfg  = this._carregarAtividadeRegimes();
      const empRegime   = this.empresaSelecionada?.regime_tributario || '';
      const idsAnuais   = new Set();
      Object.entries(grupos).forEach(([g, atvs]) => {
        const prazoGrupo = cfg[g]?.prazo || '';
        atvs.forEach(a => {
          const excecoes   = regimesCfg[String(a.atividade_id)] || [];
          const excecao    = excecoes.find(ex => ex.regime === empRegime);
          const prazoFinal = excecao ? excecao.prazo : prazoGrupo;
          if (prazoFinal === 'Anual') idsAnuais.add(a.atividade_id);
        });
      });
      if (idsAnuais.size > 0) {
        const ano = this.periodo ? this.periodo.split('/')[1] : String(new Date().getFullYear());
        try {
          const historicoAnual = await this.api(`/api/historico?empresa_id=${empresaId}&ano=${encodeURIComponent(ano)}`);
          // Para cada atividade anual sem registro no período atual, usar o mais recente do ano
          for (const h of historicoAnual) {
            if (idsAnuais.has(h.atividade_id) && !this.historicoAtual[h.atividade_id]) {
              this.historicoAtual[h.atividade_id] = h;
            }
          }
        } catch {}
      }

      this._checklistGrupos = grupos;
      this._checklistOkIds = new Set(
        Object.values(this.historicoAtual).filter(h => h.status === 'OK').map(h => h.atividade_id)
      );
      this._checklistNaIds = new Set(
        Object.values(this.historicoAtual).filter(h => h.status === 'Não Aplicável').map(h => h.atividade_id)
      );

      this._renderFiltrosPrazo();
      this._renderChecklistAtividades();
    } catch (e) { console.error(e); }
  }

  _renderFiltrosPrazo() {
    const filterEl = document.getElementById('db-prazo-filter');
    if (!filterEl) return;
    const cfg         = this._carregarGruposConfig();
    const grupos      = this._checklistGrupos || {};
    const regimesCfg  = this._carregarAtividadeRegimes();
    const empRegime   = this.empresaSelecionada?.regime_tributario || '';

    // Coleta prazos efetivos: prazo do grupo + exceções de regime por atividade
    const prazosSet = new Set();
    Object.entries(grupos).forEach(([g, atvs]) => {
      const prazoGrupo = cfg[g]?.prazo || '';
      atvs.forEach(a => {
        const excecao = (regimesCfg[String(a.atividade_id)] || []).find(ex => ex.regime === empRegime);
        const pFinal  = excecao ? excecao.prazo : prazoGrupo;
        if (pFinal) prazosSet.add(pFinal);
      });
    });
    const prazosPresentes = [...prazosSet].sort();

    if (!prazosPresentes.length) { filterEl.innerHTML = ''; return; }

    const btnStyle = (ativo) => `
      padding:5px 14px;border-radius:20px;font-size:0.78rem;font-weight:600;cursor:pointer;border:1px solid;
      ${ativo
        ? 'background:#2b6cb0;color:#fff;border-color:#2b6cb0;'
        : 'background:#f0f4f8;color:#4a5568;border-color:#e2e8f0;'}`;

    filterEl.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        <button class="prazo-btn" data-prazo="" style="${btnStyle(!this._filtroPrazo)}">Todos</button>
        ${prazosPresentes.map(p =>
          `<button class="prazo-btn" data-prazo="${p}" style="${btnStyle(this._filtroPrazo === p)}">${p}</button>`
        ).join('')}
      </div>`;

    filterEl.querySelectorAll('.prazo-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this._filtroPrazo = btn.dataset.prazo;
        this._renderFiltrosPrazo();
        this._renderChecklistAtividades();
      });
    });
  }

  _renderChecklistAtividades() {
    const container = document.getElementById('db-atividades-container');
    if (!container) return;
    const grupos      = this._checklistGrupos || {};
    const okIds       = this._checklistOkIds  || new Set();
    const naIds       = this._checklistNaIds  || new Set();
    const cfg         = this._carregarGruposConfig();
    const regimesCfg  = this._carregarAtividadeRegimes();
    const empRegime   = this.empresaSelecionada?.regime_tributario || '';

    // Retorna prazo efetivo de uma atividade considerando exceções de regime
    const prazoEfetivo = (grupo, atividadeId) => {
      const excecao = (regimesCfg[String(atividadeId)] || []).find(ex => ex.regime === empRegime);
      return excecao ? excecao.prazo : (cfg[grupo]?.prazo || '');
    };

    const habilitadas = Object.values(grupos).flat();
    if (!habilitadas.length) {
      container.innerHTML = '<div class="atividades-vazio">Nenhuma atividade habilitada</div>';
      return;
    }

    // Filtra atividades individualmente pelo prazo efetivo (não o grupo inteiro)
    const gruposFiltrados = Object.entries(grupos)
      .map(([grupo, atvs]) => {
        const atvsVisiveis = this._filtroPrazo
          ? atvs.filter(a => prazoEfetivo(grupo, a.atividade_id) === this._filtroPrazo)
          : atvs;
        return [grupo, atvsVisiveis];
      })
      .filter(([, atvs]) => atvs.length > 0);

    if (!gruposFiltrados.length) {
      container.innerHTML = `<div class="atividades-vazio">Nenhuma atividade com prazo "${this._filtroPrazo}"</div>`;
      return;
    }

    const empresaId = this.empresaSelecionada?.id;
    container.innerHTML = gruposFiltrados.map(([grupo, atvsGrupo]) => {
      const integrado  = this._gruposIntegrados?.includes(grupo);
      const concluidas = atvsGrupo.filter(a => okIds.has(a.atividade_id) || naIds.has(a.atividade_id)).length;
      const prazo      = cfg[grupo]?.prazo || '';
      return `
        <div class="grupo-section">
          <div class="grupo-header">
            <span class="grupo-label">${grupo}</span>
            <span class="grupo-count ${concluidas === atvsGrupo.length ? 'completo' : ''}">${concluidas}/${atvsGrupo.length}</span>
            ${prazo ? `<span style="font-size:0.7rem;font-weight:700;color:#2b6cb0;background:#ebf8ff;border:1px solid #bee3f8;padding:1px 8px;border-radius:10px">${prazo}</span>` : ''}
            ${integrado ? '<span class="badge-integrado">Integrado</span>' : ''}
          </div>
          <div class="atividades-grid">
            ${atvsGrupo.map(a => {
              const isOK = okIds.has(a.atividade_id);
              const isNA = naIds.has(a.atividade_id);
              const dot = isOK
                ? `<svg class="atv-dot" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="#22c55e"/><polyline points="5,10 8.5,13.5 15,7" stroke="white" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`
                : isNA
                ? `<svg class="atv-dot" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="#ef4444"/><line x1="6.5" y1="6.5" x2="13.5" y2="13.5" stroke="white" stroke-width="2.5" stroke-linecap="round"/><line x1="13.5" y1="6.5" x2="6.5" y2="13.5" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>`
                : `<svg class="atv-dot" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="none" stroke="#cbd5e0" stroke-width="2" stroke-dasharray="3.5 2"/></svg>`;
              return `
                <button class="atividade-btn ${isOK ? 'concluida' : isNA ? 'na' : ''}"
                  data-id="${a.atividade_id}"
                  data-nome="${a.nome.replace(/"/g,'&quot;')}"
                  data-grupo="${a.grupo || 'Geral'}"
                  data-status="${isOK ? 'OK' : isNA ? 'NA' : ''}">
                  ${dot}
                  <span class="atv-nome">${a.nome}</span>
                </button>`;
            }).join('')}
          </div>
        </div>`;
    }).join('');

    container.querySelectorAll('.atividade-btn').forEach(btn =>
      btn.addEventListener('click', () => this.abrirModalAtividade(btn, empresaId)));
  }

  // ctx só vem do Status: { empresa, periodo, historico, atividade, filiais }. Sem ele, vale o que está aberto no Checklist.
  abrirModalAtividade(btn, empresaId, ctx = null) {
    if (!this.usuario) { alert('Selecione um usuário primeiro (canto inferior esquerdo)'); return; }
    const atividadeId = parseInt(btn.dataset.id);
    const status = btn.dataset.status;
    const nomeAtv = btn.dataset.nome || btn.textContent.trim();
    const grupo   = btn.dataset.grupo || '';

    const empresa = ctx?.empresa || this.filiais?.find(f => f.id === empresaId) || this.empresaSelecionada;
    const confirmar = novo => ctx ? this._confirmarAtividadeStatus(ctx, atividadeId, novo)
                                  : this.confirmarAtividade(atividadeId, empresaId, novo, btn, grupo);
    document.getElementById('modal-atv-nome').textContent = nomeAtv;
    document.getElementById('modal-atv-empresa').textContent = empresa?.nome || '';
    document.getElementById('modal-atv-periodo').textContent = ctx?.periodo || this.periodo;

    const h = ctx ? ctx.historico : this._getHistorico(atividadeId, empresaId);
    document.getElementById('modal-atv-obs').value = h?.observacao || '';
    this._atvAnexosSaved = [...(h?.anexos || [])];
    this._atvAnexosPending = [];
    this._atualizarPreviewAtv();
    document.getElementById('modal-atv-file').onchange = (e) => {
      Array.from(e.target.files).forEach(f => this._atvAnexosPending.push(f));
      e.target.value = '';
      this._atualizarPreviewAtv();
    };

    const btns = document.getElementById('modal-atv-btns');
    btns.innerHTML = '';

    const mk = (html, styles, onClick) => {
      const b = document.createElement('button');
      b.innerHTML = html;
      b.style.cssText = `padding:10px 14px;border-radius:6px;cursor:pointer;font-size:0.85rem;font-weight:600;border:none;display:flex;align-items:center;gap:5px;${styles}`;
      b.addEventListener('click', onClick);
      return b;
    };

    btns.appendChild(mk('Cancelar', 'background:#edf2f7;color:#4a5568;', () =>
      document.getElementById('modal-atividade').classList.remove('show')));

    const spacer = document.createElement('div');
    spacer.style.flex = '1';
    btns.appendChild(spacer);

    if (status === 'OK') {
      btns.appendChild(mk('↩ Cancelar OK', 'background:#fefcbf;color:#744210;border:1px solid #f6e05e;', () => confirmar(null)));
    } else if (status === 'NA') {
      btns.appendChild(mk('↩ Cancelar N/A', 'background:#fefcbf;color:#744210;border:1px solid #f6e05e;', () => confirmar(null)));
    }

    btns.appendChild(mk('<span style="color:#000;font-weight:900;font-size:1rem">✕</span> Não Aplicável',
      'background:#e74c3c;color:white;',
      () => confirmar('Não Aplicável')));

    btns.appendChild(mk('✓ Registrar OK', 'background:#27ae60;color:white;',
      () => confirmar('OK')));

    // Botão de descrição
    const descArea = document.getElementById('modal-atv-desc-area');
    const descBtn  = document.getElementById('btn-modal-atv-desc');
    const atv = ctx ? ctx.atividade : this._atividadesEmpresa?.find(a => a.atividade_id === atividadeId);

    const _renderDescArea = (editando) => {
      const descAtual = atv?.descricao || '';
      if (editando) {
        descArea.innerHTML = `
          <textarea id="modal-desc-input" rows="4"
            style="width:100%;padding:8px 10px;border:1px solid #bee3f8;border-radius:6px;font-size:0.85rem;font-family:inherit;resize:vertical;box-sizing:border-box;background:#fff">${descAtual}</textarea>
          <div style="display:flex;gap:8px;margin-top:8px;justify-content:flex-end">
            <button id="btn-desc-cancelar" style="padding:5px 14px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:#4a5568;font-size:0.8rem;cursor:pointer;font-weight:600">Cancelar</button>
            <button id="btn-desc-salvar" style="padding:5px 14px;border:none;border-radius:6px;background:#3498db;color:#fff;font-size:0.8rem;cursor:pointer;font-weight:600">✓ Salvar</button>
          </div>`;
        document.getElementById('btn-desc-cancelar').onclick = () => _renderDescArea(false);
        document.getElementById('btn-desc-salvar').onclick = async () => {
          const novaDesc = document.getElementById('modal-desc-input').value.trim();
          try {
            await this.api(`/api/atividades/${atividadeId}`, {
              method: 'PUT', body: JSON.stringify({ descricao: novaDesc })
            });
            if (atv) atv.descricao = novaDesc;
            _renderDescArea(false);
          } catch { alert('Erro ao salvar descrição.'); }
        };
        document.getElementById('modal-desc-input').focus();
      } else {
        const texto = atv?.descricao?.trim();
        descArea.innerHTML = `
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
            <p style="margin:0;font-size:0.85rem;color:${texto ? '#2d3748' : '#a0aec0'};line-height:1.5;flex:1">
              ${texto ? texto.replace(/\n/g, '<br>') : 'Nenhuma descrição cadastrada.'}
            </p>
            <button id="btn-desc-editar" style="flex-shrink:0;padding:3px 10px;border:1px solid #e2e8f0;border-radius:6px;background:#fff;color:#4a5568;font-size:0.75rem;cursor:pointer;font-weight:600">✏ Editar</button>
          </div>`;
        document.getElementById('btn-desc-editar').onclick = () => _renderDescArea(true);
      }
    };

    // Reset: fechar área ao abrir o modal
    descArea.style.display = 'none';
    descBtn.style.background = '';
    descBtn.onclick = () => {
      const aberto = descArea.style.display !== 'none';
      if (aberto) {
        descArea.style.display = 'none';
        descBtn.style.background = '';
      } else {
        _renderDescArea(false);
        descArea.style.display = 'block';
        descBtn.style.background = '#ebf8ff';
      }
    };

    document.getElementById('btn-modal-atv-close').onclick =
      () => document.getElementById('modal-atividade').classList.remove('show');
    document.getElementById('modal-atividade').classList.add('show');
    document.getElementById('modal-atv-obs').focus();
  }

  async confirmarAtividade(atividadeId, empresaId, novoStatus, btn, grupo) {
    const obs = document.getElementById('modal-atv-obs').value.trim();
    const novosAnexos = await this._uploadPendentes(this._atvAnexosPending || [], `atv_${empresaId}_${atividadeId}`);
    const anexos = [...(this._atvAnexosSaved || []), ...novosAnexos];
    document.getElementById('modal-atividade').classList.remove('show');

    const isMatriz = empresaId === this.empresaSelecionada?.id;
    const h = this._getHistorico(atividadeId, empresaId);

    try {
      if (h) {
        await this.api(`/api/historico/${h.id}`, { method: 'DELETE' });
        this._setHistorico(atividadeId, empresaId, null);
        btn.classList.remove('concluida', 'na');
        btn.dataset.status = '';
      }

      if (novoStatus === null) {
        if (isMatriz) await this.carregarHistorico();
        return;
      }

      const novo = await this.api('/api/historico', {
        method: 'POST',
        body: JSON.stringify({ empresa_id: empresaId, atividade_id: atividadeId,
          periodo: this.periodo, usuario: this.usuario, status: novoStatus, observacao: obs, anexos,
          ...this._dadosMarcacao(this.empresaSelecionada?.id) })
      });
      this._setHistorico(atividadeId, empresaId, novo);

      btn.classList.toggle('concluida', novoStatus === 'OK');
      btn.classList.toggle('na', novoStatus === 'Não Aplicável');
      btn.dataset.status = novoStatus === 'OK' ? 'OK' : 'NA';

      // Propagar para filiais se grupo integrado e é a empresa matriz
      if (isMatriz && this.filiais?.length > 0 && grupo && this._gruposIntegrados?.includes(grupo)) {
        await this._propagarGrupoIntegrado(atividadeId, novoStatus, obs);
      }

      if (isMatriz) await this.carregarHistorico();
      else this._atualizarProgressoFilial(btn, empresaId);

    } catch (e) { console.error(e); alert('Erro ao registrar: ' + e.message); }
  }

  _getHistorico(atividadeId, empresaId) {
    if (empresaId === this.empresaSelecionada?.id) return this.historicoAtual[atividadeId];
    return (this._historicoFiliais[empresaId] || {})[atividadeId];
  }

  _setHistorico(atividadeId, empresaId, h) {
    if (empresaId === this.empresaSelecionada?.id) {
      if (h) this.historicoAtual[atividadeId] = h;
      else delete this.historicoAtual[atividadeId];
    } else {
      if (!this._historicoFiliais[empresaId]) this._historicoFiliais[empresaId] = {};
      if (h) this._historicoFiliais[empresaId][atividadeId] = h;
      else delete this._historicoFiliais[empresaId][atividadeId];
    }
  }

  async _propagarGrupoIntegrado(atividadeId, status, obs) {
    for (const filial of this.filiais) {
      try {
        const hf = this._getHistorico(atividadeId, filial.id);
        if (hf) {
          await this.api(`/api/historico/${hf.id}`, { method: 'DELETE' });
          this._setHistorico(atividadeId, filial.id, null);
        }
        if (status) {
          const novo = await this.api('/api/historico', {
            method: 'POST',
            body: JSON.stringify({ empresa_id: filial.id, atividade_id: atividadeId,
              periodo: this.periodo, usuario: this.usuario, status, observacao: obs,
              ...this._dadosMarcacao(this.empresaSelecionada?.id) })
          });
          this._setHistorico(atividadeId, filial.id, novo);
          const filialBtn = document.querySelector(
            `.filial-atv-btn[data-id="${atividadeId}"][data-empresa-id="${filial.id}"]`);
          if (filialBtn) {
            filialBtn.classList.toggle('concluida', status === 'OK');
            filialBtn.classList.toggle('na', status === 'Não Aplicável');
            filialBtn.dataset.status = status === 'OK' ? 'OK' : 'NA';
            this._atualizarProgressoFilial(filialBtn, filial.id);
          }
        }
      } catch (ef) { console.error('Erro propagando filial:', ef); }
    }
  }

  _atualizarProgressoFilial(btn, empresaId) {
    const bloco = btn.closest('.filial-bloco');
    if (!bloco) return;
    const hist = this._historicoFiliais[empresaId] || {};
    const habilitadas = (this._atividadesEmpresa || []).filter(a => a.habilitada);
    const total = habilitadas.length;
    const ok = Object.values(hist).filter(h => h.status === 'OK' || h.status === 'Não Aplicável').length;
    const pct = total > 0 ? Math.round((ok / total) * 100) : 0;
    const badge = bloco.querySelector('.filial-pct-badge');
    if (badge) {
      const cor = pct === 100 ? '#27ae60' : pct >= 50 ? '#e67e22' : '#e74c3c';
      badge.textContent = `${pct}% (${ok}/${total})`;
      badge.style.color = cor;
      badge.style.background = pct === 100 ? '#f0fff4' : '#fff5f5';
      badge.style.borderColor = pct === 100 ? '#9ae6b4' : '#fed7d7';
    }
  }

  // ── Filiais ────────────────────────────────────────────────────────────────
  async renderFiliais(empresa) {
    try {
      const [atividades, ...historicoFiliais] = await Promise.all([
        this.api(`/api/empresas/${empresa.id}/atividades`),
        ...this.filiais.map(f =>
          this.api(`/api/historico?empresa_id=${f.id}&periodo=${encodeURIComponent(this.periodo)}`).catch(() => []))
      ]);

      this._atividadesEmpresa = atividades;
      this._historicoFiliais = {};
      const habilitadas = atividades.filter(a => a.habilitada);
      const grupos = [...new Set(habilitadas.map(a => a.grupo || 'Geral'))].sort();

      const filiaisData = this.filiais.map((f, i) => {
        const hist = historicoFiliais[i] || [];
        this._historicoFiliais[f.id] = {};
        hist.forEach(h => { this._historicoFiliais[f.id][h.atividade_id] = h; });
        const ok = hist.filter(h => h.status === 'OK' || h.status === 'Não Aplicável').length;
        const total = habilitadas.length;
        const pct = total > 0 ? Math.round((ok / total) * 100) : 0;
        const okIds = new Set(hist.filter(h => h.status === 'OK').map(h => h.atividade_id));
        const naIds = new Set(hist.filter(h => h.status === 'Não Aplicável').map(h => h.atividade_id));
        return { ...f, ok, total, pct, okIds, naIds };
      });

      this._filiaisGruposAll = grupos;
      this._filiaisHabilitadas = habilitadas;
      this._filiaisDataCache = filiaisData;

      const gi = this._gruposIntegrados;
      return `
        <div class="card" style="padding:0;overflow:hidden">
          <div id="filiais-header" style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #f0f0f0;cursor:pointer;user-select:none">
            <div style="display:flex;align-items:center;gap:8px">
              <span id="filiais-chevron" style="color:#a0aec0;font-size:0.7rem">▶</span>
              <span>🏢</span>
              <span style="font-weight:700;text-transform:uppercase;font-size:0.78rem;color:#718096;letter-spacing:.05em">
                FILIAIS (${this.filiais.length})
              </span>
            </div>
            <div style="display:flex;gap:8px" onclick="event.stopPropagation()">
              <button class="btn btn-primary btn-sm" id="btn-sincronizar-filiais">⟳ Sincronizar Filiais</button>
              <button class="btn btn-sm" id="btn-configurar-grupos">⚙ Configurar grupos</button>
            </div>
          </div>
          <div id="filiais-corpo" style="display:none">
          ${gi.length ? `
          <div style="padding:8px 20px;background:#f0fff4;border-bottom:1px solid #c6f6d5;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-size:0.75rem;font-weight:700;color:#276749">Grupos integrados</span>
            <span style="font-size:0.72rem;color:#718096">(registrados na matriz — valem para todas as filiais):</span>
            ${gi.map(g => `<span style="background:#ebf8ff;color:#2b6cb0;padding:2px 10px;border-radius:10px;font-size:0.74rem;font-weight:600">${g}</span>`).join('')}
          </div>` : ''}
          <div id="filiais-prazo-filter" style="padding:10px 20px 0 20px"></div>
          <div id="filiais-lista" style="max-height:calc(100vh - 240px);overflow-y:auto">
            ${this._filiaisListaHtml()}
          </div>
          </div>
        </div>`;
    } catch (e) { return `<div class="loading">Erro ao carregar filiais: ${e.message}</div>`; }
  }

  // Prazo efetivo de uma atividade para uma empresa (considera exceção de regime tributário)
  _prazoEfetivoFilial(grupo, atividadeId, regime) {
    const cfg = this._carregarGruposConfig();
    const regimesCfg = this._carregarAtividadeRegimes();
    const excecao = (regimesCfg[String(atividadeId)] || []).find(ex => ex.regime === regime);
    return excecao ? excecao.prazo : (cfg[grupo]?.prazo || '');
  }

  _filiaisListaHtml() {
    const grupos = this._filiaisGruposAll || [];
    const habilitadas = this._filiaisHabilitadas || [];
    const filiaisData = this._filiaisDataCache || [];
    const filtro = this._filtroPrazoFiliais;

    return filiaisData.map(f => {
      const cor = f.pct === 100 ? '#27ae60' : f.pct >= 50 ? '#e67e22' : '#e74c3c';
      const gruposFiltrados = grupos
        .map(grupo => {
          let atvsGrupo = habilitadas.filter(a => (a.grupo || 'Geral') === grupo);
          if (filtro) atvsGrupo = atvsGrupo.filter(a => this._prazoEfetivoFilial(grupo, a.atividade_id, f.regime_tributario || '') === filtro);
          return [grupo, atvsGrupo];
        })
        .filter(([, atvs]) => atvs.length > 0);
      return `
        <div class="filial-bloco" data-filial-id="${f.id}">
          <div class="filial-header" style="display:flex;align-items:center;gap:10px;padding:12px 20px;cursor:pointer;border-bottom:1px solid #f0f0f0">
            <span class="filial-arrow" style="color:#a0aec0;font-size:0.7rem;transition:transform .2s;flex-shrink:0">▶</span>
            <div style="flex:1;min-width:0">
              <span style="font-weight:600;font-size:0.85rem">${f.nome}</span>
              ${f.codigo_interno ? `<span style="margin-left:8px;background:#edf2f7;color:#4a5568;padding:1px 7px;border-radius:4px;font-size:0.72rem;font-weight:700">${f.codigo_interno}</span>` : ''}
            </div>
            <span class="filial-pct-badge" style="background:${f.pct===100?'#f0fff4':'#fff5f5'};color:${cor};border:1px solid ${f.pct===100?'#9ae6b4':'#fed7d7'};padding:3px 10px;border-radius:20px;font-size:0.75rem;font-weight:700;white-space:nowrap;flex-shrink:0">
              ${f.pct}% (${f.ok}/${f.total})
            </span>
          </div>
          <div class="filial-body" style="display:none;padding:14px 20px;background:#fafafa;border-bottom:1px solid #f0f0f0">
            ${gruposFiltrados.length ? gruposFiltrados.map(([grupo, atvsGrupo]) => `
              <div style="margin-bottom:14px">
                <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:#718096;margin-bottom:6px;letter-spacing:.05em">${grupo}</div>
                <div class="atividades-grid">
                  ${atvsGrupo.map(a => `
                    <button class="atividade-btn filial-atv-btn ${f.okIds.has(a.atividade_id)?'concluida':f.naIds.has(a.atividade_id)?'na':''}"
                      data-id="${a.atividade_id}"
                      data-empresa-id="${f.id}"
                      data-nome="${a.nome.replace(/"/g,'&quot;')}"
                      data-grupo="${a.grupo||'Geral'}"
                      data-status="${f.okIds.has(a.atividade_id)?'OK':f.naIds.has(a.atividade_id)?'NA':''}">
                      <span class="btn-codigo">${a.codigo||''}</span>${a.nome}
                    </button>`).join('')}
                </div>
              </div>`).join('') : `<div class="atividades-vazio" style="padding:4px 0">Nenhuma atividade com prazo "${filtro}"</div>`}
          </div>
        </div>`;
    }).join('');
  }

  _renderFiliaisPrazoFiltro() {
    const filterEl = document.getElementById('filiais-prazo-filter');
    if (!filterEl) return;
    const grupos = this._filiaisGruposAll || [];
    const habilitadas = this._filiaisHabilitadas || [];
    const filiaisData = this._filiaisDataCache || [];

    const prazosSet = new Set();
    filiaisData.forEach(f => {
      grupos.forEach(grupo => {
        habilitadas.filter(a => (a.grupo || 'Geral') === grupo).forEach(a => {
          const p = this._prazoEfetivoFilial(grupo, a.atividade_id, f.regime_tributario || '');
          if (p) prazosSet.add(p);
        });
      });
    });
    const prazosPresentes = [...prazosSet].sort();
    if (!prazosPresentes.length) { filterEl.innerHTML = ''; return; }

    const btnStyle = (ativo) => `
      padding:5px 14px;border-radius:20px;font-size:0.78rem;font-weight:600;cursor:pointer;border:1px solid;
      ${ativo
        ? 'background:#2b6cb0;color:#fff;border-color:#2b6cb0;'
        : 'background:#f0f4f8;color:#4a5568;border-color:#e2e8f0;'}`;

    filterEl.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
        <button class="prazo-btn-filiais" data-prazo="" style="${btnStyle(!this._filtroPrazoFiliais)}">Todos</button>
        ${prazosPresentes.map(p =>
          `<button class="prazo-btn-filiais" data-prazo="${p}" style="${btnStyle(this._filtroPrazoFiliais === p)}">${p}</button>`
        ).join('')}
      </div>`;

    filterEl.querySelectorAll('.prazo-btn-filiais').forEach(btn => {
      btn.addEventListener('click', () => {
        this._filtroPrazoFiliais = btn.dataset.prazo;
        this._renderFiliaisPrazoFiltro();
        this._atualizarFiliaisLista();
      });
    });
  }

  _atualizarFiliaisLista() {
    const lista = document.getElementById('filiais-lista');
    if (!lista) return;
    // Preserva quais blocos de filial estavam abertos antes de recriar o HTML
    const abertos = new Set(
      [...lista.querySelectorAll('.filial-bloco')]
        .filter(b => b.querySelector('.filial-body')?.style.display === 'block')
        .map(b => b.dataset.filialId)
    );
    lista.innerHTML = this._filiaisListaHtml();
    this._configurarEventosFiliaisLista();
    lista.querySelectorAll('.filial-bloco').forEach(bloco => {
      if (!abertos.has(bloco.dataset.filialId)) return;
      const body  = bloco.querySelector('.filial-body');
      const arrow = bloco.querySelector('.filial-arrow');
      if (body) body.style.display = 'block';
      if (arrow) arrow.style.transform = 'rotate(90deg)';
    });
  }

  // Recarrega o histórico das filiais para o período atual sem fechar os blocos já abertos
  async _recarregarFiliaisPeriodo() {
    if (!this.filiais || !this.filiais.length) return;
    const habilitadas = this._filiaisHabilitadas || [];
    try {
      const historicoFiliais = await Promise.all(
        this.filiais.map(f =>
          this.api(`/api/historico?empresa_id=${f.id}&periodo=${encodeURIComponent(this.periodo)}`).catch(() => []))
      );
      this._historicoFiliais = {};
      this._filiaisDataCache = this.filiais.map((f, i) => {
        const hist = historicoFiliais[i] || [];
        this._historicoFiliais[f.id] = {};
        hist.forEach(h => { this._historicoFiliais[f.id][h.atividade_id] = h; });
        const ok = hist.filter(h => h.status === 'OK' || h.status === 'Não Aplicável').length;
        const total = habilitadas.length;
        const pct = total > 0 ? Math.round((ok / total) * 100) : 0;
        const okIds = new Set(hist.filter(h => h.status === 'OK').map(h => h.atividade_id));
        const naIds = new Set(hist.filter(h => h.status === 'Não Aplicável').map(h => h.atividade_id));
        return { ...f, ok, total, pct, okIds, naIds };
      });
      this._atualizarFiliaisLista();
    } catch (e) { console.error(e); }
  }

  _configurarEventosFiliaisLista() {
    document.querySelectorAll('.filial-header').forEach(header => {
      header.addEventListener('click', () => {
        const bloco = header.closest('.filial-bloco');
        const body  = bloco.querySelector('.filial-body');
        const arrow = header.querySelector('.filial-arrow');
        const open  = body.style.display !== 'none';
        body.style.display  = open ? 'none' : 'block';
        arrow.style.transform = open ? '' : 'rotate(90deg)';
      });
    });

    document.querySelectorAll('.filial-atv-btn').forEach(btn =>
      btn.addEventListener('click', () => this.abrirModalAtividade(btn, parseInt(btn.dataset.empresaId))));
  }

  configurarEventosFiliais(matrizId) {
    const filiaisHeader = document.getElementById('filiais-header');
    if (filiaisHeader) {
      filiaisHeader.addEventListener('click', () => {
        const corpo = document.getElementById('filiais-corpo');
        const chevron = document.getElementById('filiais-chevron');
        const aberto = corpo.style.display !== 'none';
        corpo.style.display = aberto ? 'none' : '';
        chevron.textContent = aberto ? '▶' : '▼';
      });
    }

    this._renderFiliaisPrazoFiltro();
    this._configurarEventosFiliaisLista();

    document.getElementById('btn-sincronizar-filiais')?.addEventListener('click', async () => {
      if (!this.usuario) { alert('Selecione um usuário primeiro'); return; }
      if (!confirm(`Sincronizar tudo da matriz para as ${this.filiais.length} filial(ais) no período ${this.periodo}?`)) return;
      try {
        const r = await this.api(`/api/empresas/${matrizId}/sincronizar`, {
          method: 'POST',
          body: JSON.stringify({ periodo: this.periodo, usuario: this.usuario })
        });
        alert(`${r.sincronizados} atividade(s) sincronizada(s)!`);
        await this.selecionarEmpresa(this.empresaSelecionada);
      } catch (e) { alert('Erro: ' + e.message); }
    });

    document.getElementById('btn-configurar-grupos')?.addEventListener('click', () =>
      this.abrirConfigurarGrupos(matrizId));
  }

  async abrirConfigurarGrupos(matrizId) {
    const grupos = [...new Set((this._atividadesEmpresa || []).filter(a => a.habilitada).map(a => a.grupo || 'Geral'))].sort();
    const lista = document.getElementById('modal-grupos-lista');
    lista.innerHTML = grupos.map(g => `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid #f0f0f0">
        <div>
          <div style="font-weight:600;font-size:0.9rem">${g}</div>
          <div style="font-size:0.74rem;color:#718096">Ao marcar na matriz → marca nas filiais automaticamente</div>
        </div>
        <label class="toggle-ativo" style="margin:0">
          <input type="checkbox" class="grupo-toggle" data-grupo="${g}" ${this._gruposIntegrados.includes(g)?'checked':''}>
          <span class="toggle-slider"></span>
        </label>
      </div>`).join('');

    const salvarBtn = document.getElementById('btn-salvar-grupos');
    salvarBtn.onclick = async () => {
      const selecionados = [...document.querySelectorAll('.grupo-toggle:checked')].map(cb => cb.dataset.grupo);
      try {
        this._gruposIntegrados = await this.api(`/api/empresas/${matrizId}/grupos-integrados`, {
          method: 'PUT', body: JSON.stringify({ grupos: selecionados })
        });
        document.getElementById('modal-grupos').classList.remove('show');
        await this.selecionarEmpresa(this.empresaSelecionada);
      } catch (e) { alert('Erro: ' + e.message); }
    };

    document.getElementById('btn-modal-grupos-close').onclick =
      () => document.getElementById('modal-grupos').classList.remove('show');
    document.getElementById('modal-grupos').classList.add('show');
  }

  async carregarHistorico() {
    if (!this.empresaSelecionada) return;
    try {
      const historico = await this.api(`/api/historico?empresa_id=${this.empresaSelecionada.id}&periodo=${encodeURIComponent(this.periodo)}`);
      const container = document.getElementById('db-historico-lista');
      if (!container) return;

      // Atualiza o label "Atualizado HH:MM" no cabeçalho
      const agora = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const syncEl = document.querySelector('.sync-info');
      if (syncEl) syncEl.textContent = `Atualizado ${agora}`;

      if (!historico.length) {
        container.innerHTML = '<div class="historico-vazio">Nenhum registro neste período</div>';
        return;
      }

      container.innerHTML = historico.map(h => {
        const isOK = h.status === 'OK';
        const badge = isOK
          ? `<span class="hi-badge hi-badge-ok">✅ OK</span>`
          : `<span class="hi-badge hi-badge-na">❌ N/A</span>`;
        const obs = h.observacao
          ? ` · <em class="hi-obs-inline">"${h.observacao}"</em>`
          : '';
        return `
          <div class="historico-item" data-hist-id="${h.id}" data-atv-id="${h.atividade_id}">
            <div class="hi-linha1">
              <span class="hi-atividade">${h.atividade_nome || '—'}</span>
              ${badge}
              <span class="hi-spacer"></span>
              <span class="hi-data">${h.data || ''}</span>
              <button class="hi-del" data-id="${h.id}" title="Remover registro">×</button>
            </div>
            <div class="hi-linha2">por <strong>${h.usuario}</strong>${obs}</div>
          </div>`;
      }).join('');

      // Bind botões de remover
      container.querySelectorAll('.hi-del').forEach(btn => {
        btn.addEventListener('click', async () => {
          const histId  = parseInt(btn.dataset.id);
          const item    = btn.closest('.historico-item');
          const atvId   = parseInt(item?.dataset.atvId);
          try {
            await this.api(`/api/historico/${histId}`, { method: 'DELETE' });
            item?.remove();
            // Desmarca o botão de atividade correspondente
            const atvBtn = document.querySelector(`.atividade-btn[data-id="${atvId}"]`);
            if (atvBtn) {
              atvBtn.classList.remove('concluida', 'na');
              atvBtn.dataset.status = '';
              delete this.historicoAtual[atvId];
            }
            if (!container.querySelector('.historico-item'))
              container.innerHTML = '<div class="historico-vazio">Nenhum registro neste período</div>';
          } catch (e) { console.error(e); }
        });
      });

    } catch (e) { console.error(e); }
  }

  async carregarNota() {
    if (!this.empresaSelecionada) return;
    try {
      const notas = await this.api(`/api/notas?empresa_id=${this.empresaSelecionada.id}&periodo=${encodeURIComponent(this.periodo)}`);
      this._notasCarregadas = notas || [];
      this._renderNotasList();
      const assuntoEl = document.getElementById('db-nota-assunto');
      if (assuntoEl) assuntoEl.value = '';
      const textoEl = document.getElementById('db-nota-texto');
      if (textoEl) textoEl.value = '';
      this._notaAnexosSaved = [];
      this._notaAnexosPending = [];
      this._atualizarPreviewNota();
    } catch (e) { console.error(e); }
  }

  _renderNotasList() {
    const container = document.getElementById('db-notas-lista');
    if (!container) return;
    const notas = this._notasCarregadas || [];
    if (!notas.length) {
      container.innerHTML = '<div style="color:#a0aec0;font-size:0.82rem;padding:2px 0 8px">Nenhuma anotação registrada neste período.</div>';
      return;
    }
    container.innerHTML = notas.map((n, idx) => {
      const anexosHtml = (n.anexos || []).length
        ? `<div class="nota-item-anexos">${n.anexos.map(a => `<a href="${a.url}" target="_blank" rel="noopener">${a.nome || 'Arquivo'}</a>`).join('')}</div>`
        : '';
      return `
        <div class="nota-item" data-nota-idx="${idx}">
          <div class="nota-item-header">
            ${n.assunto ? `<span class="nota-item-assunto">${n.assunto}</span>` : ''}
            <span class="nota-item-meta">${n.usuario || ''} · ${n.criado_em || n.atualizado_em || ''}</span>
            <div class="nota-item-actions">
              <button class="btn-nota-edit" data-idx="${idx}" title="Editar">✏️</button>
              <button class="btn-nota-del" data-id="${n.id}" title="Excluir">🗑️</button>
            </div>
          </div>
          <div class="nota-item-texto">${n.texto || ''}</div>
          ${anexosHtml}
        </div>`;
    }).join('');

    container.querySelectorAll('.btn-nota-del').forEach(btn => {
      btn.addEventListener('click', () => this._deletarNota(parseInt(btn.dataset.id)));
    });
    container.querySelectorAll('.btn-nota-edit').forEach(btn => {
      btn.addEventListener('click', () => this._editarNotaInline(parseInt(btn.dataset.idx)));
    });
  }

  async _deletarNota(id) {
    if (!confirm('Excluir esta anotação?')) return;
    try {
      await this.api(`/api/notas?id=${id}`, { method: 'DELETE' });
      this._notasCarregadas = (this._notasCarregadas || []).filter(n => n.id !== id);
      this._renderNotasList();
    } catch (e) { console.error(e); alert('Erro ao excluir anotação.'); }
  }

  _editarNotaInline(idx) {
    const notas = this._notasCarregadas || [];
    const n = notas[idx];
    if (!n) return;
    const container = document.getElementById('db-notas-lista');
    const card = container?.querySelector(`.nota-item[data-nota-idx="${idx}"]`);
    if (!card) return;

    const anexosExistentes = n.anexos || [];
    card.innerHTML = `
      <div class="nota-item-edit-form">
        <input class="nota-edit-assunto" type="text" value="${(n.assunto || '').replace(/"/g, '&quot;')}"
          placeholder="Assunto" style="width:100%;padding:6px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.83rem;margin-bottom:6px;box-sizing:border-box">
        <textarea class="nota-edit-texto" rows="3" style="width:100%;box-sizing:border-box;font-size:0.83rem;border:1px solid #e2e8f0;border-radius:6px;padding:8px 10px;resize:vertical">${n.texto || ''}</textarea>
        <div class="nota-edit-anexos" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">
          ${anexosExistentes.map((a, ai) => `
            <span style="display:inline-flex;align-items:center;gap:4px;font-size:0.75rem;background:#ebf8ff;border:1px solid #bee3f8;border-radius:5px;padding:2px 8px">
              <a href="${a.url}" target="_blank" rel="noopener" style="color:#3182ce;text-decoration:none">${a.nome || 'Arquivo'}</a>
              <button class="btn-nota-edit-rm-anexo" data-ai="${ai}" style="background:none;border:none;color:#fc8181;cursor:pointer;font-size:0.85rem;padding:0;line-height:1">×</button>
            </span>`).join('')}
        </div>
        <div style="display:flex;align-items:center;gap:8px;margin-top:8px">
          <button class="btn btn-primary btn-sm btn-nota-edit-salvar">Salvar</button>
          <button class="btn btn-secondary btn-sm btn-nota-edit-cancelar">Cancelar</button>
          <label style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;background:#f0f4ff;border:1px solid #c7d7ff;border-radius:7px;cursor:pointer;font-size:0.78rem;font-weight:600;color:#2563eb">
            Anexar<input class="nota-edit-file" type="file" accept="image/*,.pdf" multiple style="display:none">
          </label>
          <span class="nota-edit-status" style="font-size:0.75rem;color:#718096"></span>
        </div>
      </div>`;

    let editAnexosSaved = [...anexosExistentes];
    let editAnexosPending = [];

    card.querySelectorAll('.btn-nota-edit-rm-anexo').forEach(btn => {
      btn.addEventListener('click', () => {
        editAnexosSaved.splice(parseInt(btn.dataset.ai), 1);
        this._editarNotaInline(idx);
        const c2 = container?.querySelector(`.nota-item[data-nota-idx="${idx}"]`);
        if (c2) { c2.querySelector('.nota-edit-assunto').value = n.assunto || ''; c2.querySelector('.nota-edit-texto').value = n.texto || ''; }
      });
    });

    card.querySelector('.nota-edit-file')?.addEventListener('change', e => {
      Array.from(e.target.files).forEach(f => editAnexosPending.push(f));
      e.target.value = '';
      const st = card.querySelector('.nota-edit-status');
      if (st) st.textContent = `${editAnexosPending.length} arquivo(s) pendente(s)`;
    });

    card.querySelector('.btn-nota-edit-cancelar')?.addEventListener('click', () => this._renderNotasList());

    card.querySelector('.btn-nota-edit-salvar')?.addEventListener('click', async () => {
      const st = card.querySelector('.nota-edit-status');
      st.textContent = 'Salvando...';
      try {
        const novos = await this._uploadPendentes(editAnexosPending, `nota_${this.empresaSelecionada?.id}`);
        const anexosFinal = [...editAnexosSaved, ...novos];
        await this.api('/api/notas', { method: 'PUT', body: JSON.stringify({
          id: n.id,
          assunto: card.querySelector('.nota-edit-assunto').value.trim(),
          texto: card.querySelector('.nota-edit-texto').value,
          usuario: this.usuario,
          anexos: anexosFinal
        })});
        this._notasCarregadas[idx] = { ...n, assunto: card.querySelector('.nota-edit-assunto').value.trim(), texto: card.querySelector('.nota-edit-texto').value, anexos: anexosFinal };
        this._renderNotasList();
      } catch (e) { console.error(e); st.textContent = 'Erro ao salvar'; }
    });
  }

  async salvarNota() {
    if (!this.empresaSelecionada || !this.usuario) return;
    const st = document.getElementById('db-nota-status');
    const texto = document.getElementById('db-nota-texto')?.value?.trim();
    if (!texto) {
      st.textContent = 'Escreva algo antes de adicionar.';
      setTimeout(() => { st.textContent = ''; }, 2000);
      return;
    }
    try {
      st.textContent = 'Salvando...';
      const novosAnexos = await this._uploadPendentes(this._notaAnexosPending || [], `nota_${this.empresaSelecionada.id}`);
      const anexos = [...(this._notaAnexosSaved || []), ...novosAnexos];
      await this.api('/api/notas', { method: 'POST', body: JSON.stringify({
        empresa_id: this.empresaSelecionada.id, periodo: this.periodo,
        usuario: this.usuario,
        assunto: document.getElementById('db-nota-assunto')?.value.trim() || '',
        texto, anexos
      })});
      document.getElementById('db-nota-assunto').value = '';
      document.getElementById('db-nota-texto').value = '';
      this._notaAnexosSaved = [];
      this._notaAnexosPending = [];
      this._atualizarPreviewNota();
      st.textContent = 'Adicionado!';
      setTimeout(() => { st.textContent = ''; }, 2000);
      await this.carregarNota();
    } catch (e) { console.error(e); st.textContent = 'Erro ao salvar'; }
  }

  _atualizarPreviewNota() {
    this._renderAnexosPreview('db-nota-anexos-preview',
      this._notaAnexosSaved || [], this._notaAnexosPending || [],
      (i) => { this._notaAnexosPending.splice(i, 1); this._atualizarPreviewNota(); },
      (i) => { this._notaAnexosSaved.splice(i, 1); this._atualizarPreviewNota(); }
    );
  }

  _atualizarPreviewAtv() {
    this._renderAnexosPreview('modal-atv-anexos-preview',
      this._atvAnexosSaved || [], this._atvAnexosPending || [],
      (i) => { this._atvAnexosPending.splice(i, 1); this._atualizarPreviewAtv(); },
      (i) => { this._atvAnexosSaved.splice(i, 1); this._atualizarPreviewAtv(); }
    );
  }

  async _uploadPendentes(files, prefixo) {
    const resultados = [];
    for (const file of files) {
      try {
        const r = await this._uploadAnexo(file, prefixo);
        resultados.push(r);
      } catch (e) { console.error('Erro upload:', e); }
    }
    return resultados;
  }

  async _uploadAnexo(file, prefixo = 'geral') {
    const ext = file.name.split('.').pop().toLowerCase();
    const caminho = `${prefixo}/${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const res = await fetch(`${CONFIG.SUPABASE_URL}/storage/v1/object/anexos/${caminho}`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${CONFIG.SUPABASE_ANON_KEY}`,
        'Content-Type': file.type || 'application/octet-stream',
        'x-upsert': 'true'
      },
      body: file
    });
    if (!res.ok) throw new Error(`Upload falhou: ${res.status}`);
    return {
      url: `${CONFIG.SUPABASE_URL}/storage/v1/object/public/anexos/${caminho}`,
      nome: file.name,
      tipo: file.type,
      tamanho: file.size
    };
  }

  _renderAnexosPreview(containerId, salvos, pendentes, onRemovePendente, onRemoveSalvo) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const isPdf = t => t === 'application/pdf';
    const isImg = t => t && t.startsWith('image/');

    const mkItem = (label, tipo, url, onX) => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:4px;';
      const isImage = isImg(tipo);
      const isPDF = isPdf(tipo);
      if (isImage && url && !url.startsWith('blob:') && url.startsWith('http')) {
        wrap.innerHTML = `
          <a href="${url}" target="_blank" style="display:block;width:60px;height:60px;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;flex-shrink:0">
            <img src="${url}" style="width:100%;height:100%;object-fit:cover" alt="${label}">
          </a>`;
      } else if (isImage && url) {
        wrap.innerHTML = `
          <div style="width:60px;height:60px;border-radius:8px;overflow:hidden;border:1px solid #e2e8f0;background:#f0f4ff;display:flex;align-items:center;justify-content:center">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          </div>`;
      } else {
        wrap.innerHTML = `
          <a href="${url || '#'}" target="${url ? '_blank' : '_self'}" style="width:60px;height:60px;border-radius:8px;border:1px solid #e2e8f0;background:#fff5f5;display:flex;align-items:center;justify-content:center;text-decoration:none">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#e53e3e" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
          </a>`;
      }
      const nome = document.createElement('span');
      nome.style.cssText = 'font-size:0.62rem;color:#718096;max-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:center';
      nome.textContent = label;
      const xBtn = document.createElement('button');
      xBtn.innerHTML = '×';
      xBtn.style.cssText = 'position:absolute;top:-5px;right:-5px;width:16px;height:16px;border-radius:50%;background:#e53e3e;color:#fff;border:none;cursor:pointer;font-size:0.7rem;line-height:1;display:flex;align-items:center;justify-content:center;padding:0';
      xBtn.addEventListener('click', onX);
      wrap.appendChild(nome);
      wrap.appendChild(xBtn);
      return wrap;
    };

    el.innerHTML = '';
    salvos.forEach((a, i) => el.appendChild(mkItem(a.nome, a.tipo, a.url, () => onRemoveSalvo(i))));
    pendentes.forEach((f, i) => {
      const blobUrl = URL.createObjectURL(f);
      el.appendChild(mkItem(f.name, f.type, blobUrl, () => onRemovePendente(i)));
    });
  }

  _renderAnexosMini(anexos) {
    if (!anexos || !anexos.length) return '';
    const isPDF = a => a.tipo === 'application/pdf';
    return `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">
      ${anexos.map(a => isPDF(a)
        ? `<a href="${a.url}" target="_blank" title="${a.nome}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;background:#fff5f5;border:1px solid #fed7d7;border-radius:6px;color:#c53030;font-size:0.72rem;text-decoration:none;font-weight:600">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            ${a.nome}
          </a>`
        : `<a href="${a.url}" target="_blank" title="${a.nome}">
            <img src="${a.url}" style="width:44px;height:44px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0" alt="${a.nome}">
          </a>`
      ).join('')}
    </div>`;
  }

  iniciarAutoRefresh() {
    this.refreshInterval = setInterval(async () => {
      await this.verificarConexao();
      if (this.currentTab === 'dashboard' && this.empresaSelecionada) {
        await Promise.all([this.carregarHistorico(), this.carregarAtividades()]);
      }
    }, 5000);
  }

  // ── Atividades ────────────────────────────────────────────────────────────
  // Setores, prazos de grupo e exceções por regime ficam na tabela conta_config.
  // O localStorage é só um cache: ao abrir o app, o banco sobrescreve o cache.
  // Na primeira vez em cada navegador, o que só existia nele é somado ao banco
  // (em conflito vale o banco), para não perder configurações antigas.
  async _sincronizarConfigConta() {
    let remoto;
    try { remoto = await this.api('/api/config'); }
    catch (e) { console.error('[Config] Não foi possível carregar do servidor:', e.message); return; }
    const conta      = this.contaId || 'default';
    const flagMigrou = 'gridflow_config_migrada_' + conta;
    const migrar     = !localStorage.getItem(flagMigrou);
    let migrouTudo   = true;
    for (const chave of ['grupos', 'atv_regimes', 'setores']) {
      const lsKey = 'gridflow_' + chave + '_' + conta;
      let valor = remoto[chave];
      if (migrar) {
        let local = null;
        try { local = JSON.parse(localStorage.getItem(lsKey)); } catch {}
        const unido = this._unirConfigConta(chave, valor, local);
        if (local && Object.keys(unido).length && JSON.stringify(unido) !== JSON.stringify(valor)) {
          try {
            await this.api('/api/config/' + chave, { method: 'PUT', body: JSON.stringify({ valor: unido }) });
            valor = unido;
          } catch (e) {
            console.error('[Config] Falha ao migrar', chave, '-', e.message);
            migrouTudo = false;
            continue; // mantém o cache local para tentar de novo na próxima abertura
          }
        }
      }
      if (valor !== undefined) localStorage.setItem(lsKey, JSON.stringify(valor));
    }
    if (migrar && migrouTudo) localStorage.setItem(flagMigrou, '1');
  }
  _unirConfigConta(chave, remoto, local) {
    if (chave === 'setores') return [...new Set([...(remoto || []), ...(local || [])])];
    const unido = { ...(local || {}), ...(remoto || {}) };
    if (chave === 'grupos') {
      Object.keys(unido).forEach(g => { unido[g] = { ...(remoto?.[g] || {}), ...(local?.[g] || {}), ...(remoto?.[g] || {}) }; });
    }
    return unido;
  }
  _enviarConfigConta(chave, valor) {
    this.api('/api/config/' + chave, { method: 'PUT', body: JSON.stringify({ valor }) })
      .catch(e => alert('Erro ao salvar configuração no servidor: ' + e.message));
  }
  _carregarGruposConfig() {
    try { return JSON.parse(localStorage.getItem('gridflow_grupos_' + (this.contaId || 'default')) || '{}'); } catch { return {}; }
  }
  _salvarGruposConfig(cfg) {
    localStorage.setItem('gridflow_grupos_' + (this.contaId || 'default'), JSON.stringify(cfg));
    this._enviarConfigConta('grupos', cfg);
  }
  _carregarAtividadeRegimes() {
    try { return JSON.parse(localStorage.getItem('gridflow_atv_regimes_' + (this.contaId || 'default')) || '{}'); } catch { return {}; }
  }
  _salvarAtividadeRegimes(cfg) {
    localStorage.setItem('gridflow_atv_regimes_' + (this.contaId || 'default'), JSON.stringify(cfg));
    this._enviarConfigConta('atv_regimes', cfg);
  }
  // Retorna o conjunto de atividade_id cujo prazo efetivo (considerando exceção de regime) é "Anual"
  _idsAtividadesAnuais(atividades, empresaRegime) {
    const cfg        = this._carregarGruposConfig();
    const regimesCfg = this._carregarAtividadeRegimes();
    const ids = new Set();
    atividades.forEach(a => {
      const grupo   = a.grupo || 'Geral';
      const excecao = (regimesCfg[String(a.atividade_id)] || []).find(ex => ex.regime === empresaRegime);
      const prazo   = excecao ? excecao.prazo : (cfg[grupo]?.prazo || '');
      if (prazo === 'Anual') ids.add(a.atividade_id);
    });
    return ids;
  }
  // Todos os setores da conta: os criados em "Novo setor" e os usados nos grupos
  _listaSetoresConta() {
    const cfg = this._carregarGruposConfig();
    const usados = Object.values(cfg).map(c => (c?.setor || '').trim()).filter(Boolean);
    return [...new Set([...this._getSetoresPersonalizados(), ...usados])].sort((a, b) => a.localeCompare(b));
  }

  _setoresDe(c) {
    const l = Array.isArray(c?.setores) ? c.setores.filter(Boolean) : [];
    return l.length ? l : (c?.setor ? [c.setor] : []);
  }

  // Setores que o perfil enxerga, em minúsculas; null = todos (administrador ou sem setor definido)
  _visaoSetores(c = this.colaborador) {
    if (!c || c.admin || c.admin_conta) return null;
    const proprios = this._setoresDe(c);
    if (!proprios.length) return null;
    const extras = c.encarregado ? (c.setores_acompanha || []) : [];
    return new Set([...proprios, ...extras].map(s => String(s).trim().toLowerCase()));
  }

  // Caixas de marcar com os setores da conta
  _checksSetoresHtml(classe, marcados = [], desabilitados = []) {
    const setores = this._listaSetoresConta();
    if (!setores.length) return '<div style="font-size:0.78rem;color:#a0aec0">Nenhum setor criado ainda (Atividades → Novo setor).</div>';
    const m = new Set(marcados.map(s => s.toLowerCase())), d = new Set(desabilitados.map(s => s.toLowerCase()));
    return `<div style="display:flex;flex-wrap:wrap;gap:6px">${setores.map(s => `
      <label class="chk-setor" style="display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid #e2e8f0;border-radius:20px;font-size:0.8rem;cursor:pointer;${d.has(s.toLowerCase()) ? 'opacity:.45;cursor:not-allowed' : ''}">
        <input type="checkbox" class="${classe}" value="${_txt(s)}" ${m.has(s.toLowerCase()) ? 'checked' : ''} ${d.has(s.toLowerCase()) ? 'disabled' : ''}>${_txt(s)}
      </label>`).join('')}</div>`;
  }

  _setoresMarcados(classe) {
    return [...document.querySelectorAll('.' + classe + ':checked')].map(c => c.value);
  }

  _getSetoresPersonalizados() {
    try { return JSON.parse(localStorage.getItem('gridflow_setores_' + (this.contaId || 'default')) || '[]'); } catch { return []; }
  }
  _saveSetoresPersonalizados(lista) {
    localStorage.setItem('gridflow_setores_' + (this.contaId || 'default'), JSON.stringify(lista));
    this._enviarConfigConta('setores', lista);
  }

  _renderAtvExcecoes(excecoes) {
    const lista = document.getElementById('atv-excecoes-lista');
    if (!lista) return;
    const _PRAZOS = ['Mensal','Trimestral','Semestral','Anual','Eventual'];
    if (!excecoes || !excecoes.length) {
      lista.innerHTML = '<div style="font-size:0.76rem;color:#a0aec0">Nenhuma exceção cadastrada</div>';
      return;
    }
    lista.innerHTML = excecoes.map((ex, i) => `
      <div class="atv-excecao-row" style="display:flex;align-items:center;gap:5px">
        <select class="excecao-regime-sel" data-idx="${i}"
          style="flex:1;padding:5px 7px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.78rem;color:#4a5568;background:#fff">
          ${this._REGIMES.map(r => `<option value="${r}"${r === ex.regime ? ' selected' : ''}>${r}</option>`).join('')}
        </select>
        <span style="color:#a0aec0;font-size:0.75rem;flex-shrink:0">→</span>
        <select class="excecao-prazo-sel" data-idx="${i}"
          style="flex:1;padding:5px 7px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.78rem;color:#4a5568;background:#fff">
          ${_PRAZOS.map(p => `<option value="${p}"${p === ex.prazo ? ' selected' : ''}>${p}</option>`).join('')}
        </select>
        <button class="btn-rm-excecao" data-idx="${i}" type="button"
          style="background:none;border:none;color:#fc8181;cursor:pointer;font-size:1.1rem;padding:0 3px;line-height:1;flex-shrink:0">×</button>
      </div>`).join('');

    lista.querySelectorAll('.btn-rm-excecao').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        this._atvExcecoesTemp.splice(parseInt(btn.dataset.idx), 1);
        this._renderAtvExcecoes(this._atvExcecoesTemp);
      });
    });
    lista.querySelectorAll('.excecao-regime-sel,.excecao-prazo-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const idx = parseInt(sel.dataset.idx);
        const row = lista.querySelectorAll('.atv-excecao-row')[idx];
        this._atvExcecoesTemp[idx] = {
          regime: row.querySelector('.excecao-regime-sel').value,
          prazo:  row.querySelector('.excecao-prazo-sel').value,
        };
      });
    });
  }

  async renderAtividades() {
    try {
      const atividades = await this.api('/api/atividades');
      this._todasAtividades = atividades.filter(a => a.ativo);
      const todosGrupos = [...new Set(this._todasAtividades.map(a => a.grupo || 'Geral'))].sort();
      const cfg    = this._carregarGruposConfig();
      const subtab = this._atvSubtab || 'atividades';
      const setor  = this._atvSetor ?? null;
      if (!this._modeloResumo) this._modeloResumo = await this.api('/api/modelo-padrao').catch(() => []);

      // ── Nível 1: seleção de setor ──────────────────────────────────────────
      if (setor === null) {
        const setoresPersonalizados = this._getSetoresPersonalizados();
        const setoresCfg = [...new Set(Object.values(cfg).map(c => c.setor).filter(Boolean))];
        const todosSetores = [...new Set([...setoresPersonalizados, ...setoresCfg])].sort();
        const semSetor = todosGrupos.filter(g => !cfg[g]?.setor);
        const paleta = [
          { bg: '#eff6ff', brd: '#bfdbfe', cor: '#1d4ed8' },
          { bg: '#fef3c7', brd: '#fde68a', cor: '#92400e' },
          { bg: '#f0fdf4', brd: '#bbf7d0', cor: '#166534' },
          { bg: '#fdf4ff', brd: '#e9d5ff', cor: '#7e22ce' },
          { bg: '#fff7ed', brd: '#fed7aa', cor: '#c2410c' },
          { bg: '#ecfeff', brd: '#a5f3fc', cor: '#0e7490' },
          { bg: '#fef2f2', brd: '#fecaca', cor: '#b91c1c' },
          { bg: '#f7fee7', brd: '#d9f99d', cor: '#3f6212' },
        ];
        const icones = [
          `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`,
          `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
          `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>`,
          `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
          `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
        ];

        const cards = todosSetores.map((s, i) => {
          const p   = paleta[i % paleta.length];
          const ico = icones[i % icones.length];
          const nGrupos = todosGrupos.filter(g => cfg[g]?.setor === s).length;
          const nAtvs   = this._todasAtividades.filter(a => cfg[a.grupo||'Geral']?.setor === s).length;
          return `
            <button class="atv-setor-card" data-setor="${s}"
              style="text-align:left;border:1.5px solid ${p.brd};background:${p.bg};border-radius:14px;padding:18px 20px;cursor:pointer;transition:box-shadow .15s;width:100%">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
                <div style="width:38px;height:38px;border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;flex-shrink:0;color:${p.cor}">
                  ${ico}
                </div>
                <span style="font-weight:800;font-size:1rem;color:#1e293b">${s}</span>
              </div>
              <div style="display:flex;gap:14px">
                <span style="font-size:0.78rem;color:#6b7280">${nGrupos} grupo${nGrupos!==1?'s':''}</span>
                <span style="font-size:0.78rem;color:#6b7280">${nAtvs} atividade${nAtvs!==1?'s':''}</span>
              </div>
            </button>`;
        });

        if (semSetor.length > 0) {
          const ns = semSetor.length, na = this._todasAtividades.filter(a => !cfg[a.grupo||'Geral']?.setor).length;
          cards.push(`
            <button class="atv-setor-card" data-setor="__sem_setor__"
              style="text-align:left;border:1.5px solid #e2e8f0;background:#f8fafc;border-radius:14px;padding:18px 20px;cursor:pointer;transition:box-shadow .15s;width:100%">
              <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px">
                <div style="width:38px;height:38px;border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;flex-shrink:0;color:#94a3b8">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/></svg>
                </div>
                <span style="font-weight:800;font-size:1rem;color:#64748b">Sem setor</span>
              </div>
              <div style="display:flex;gap:14px">
                <span style="font-size:0.78rem;color:#6b7280">${ns} grupo${ns!==1?'s':''}</span>
                <span style="font-size:0.78rem;color:#6b7280">${na} atividade${na!==1?'s':''}</span>
              </div>
            </button>`);
        }

        cards.push(`
          <button id="btn-novo-setor"
            style="border:1.5px dashed #cbd5e1;background:#f8fafc;border-radius:14px;padding:18px 20px;cursor:pointer;width:100%;display:flex;align-items:center;justify-content:center;gap:8px;color:#94a3b8;font-weight:600;font-size:0.88rem;transition:all .15s">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            Novo setor
          </button>`);

        return `<div class="atv-setor-grid">${cards.join('')}</div>`;
      }

      // ── Nível 2: dentro de um setor ────────────────────────────────────────
      const labelSetor = setor === '__sem_setor__' ? 'Sem setor' : setor;
      const grupos = setor === '__sem_setor__'
        ? todosGrupos.filter(g => !cfg[g]?.setor)
        : todosGrupos.filter(g => cfg[g]?.setor === setor);

      const _PRAZOS = ['Mensal','Trimestral','Semestral','Anual','Eventual'];
      const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
      const modelo = setor === '__sem_setor__' ? null : (this._modeloResumo || []).find(m => semAcento(m.setor) === semAcento(setor));
      const podePadrao = !!modelo && !!(this.colaborador?.admin || this.colaborador?.admin_conta);
      const btnPadrao = podePadrao ? `
              <button class="btn btn-padrao-setor" title="Acrescenta os grupos padrão que este setor ainda não tem; nada do que já existe é alterado"
                style="display:flex;align-items:center;gap:5px;font-size:0.82rem;padding:6px 12px;background:#f0f9ff;border-color:#bae6fd;color:#0369a1">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z"/></svg>
                Atividades padrão
              </button>` : '';
      const vazioPadrao = podePadrao && !grupos.length ? `
              <div style="margin:28px auto;max-width:420px;text-align:center;padding:24px;border:1.5px dashed #bae6fd;border-radius:14px;background:#f8fcff">
                <div style="font-weight:800;color:#0c4a6e;margin-bottom:6px">Este setor ainda não tem atividades</div>
                <div style="font-size:0.82rem;color:#475569;margin-bottom:14px">Comece pelo modelo do GridFlow: ${modelo.grupos} grupos e ${modelo.atividades} atividades de ${_txt(modelo.setor)}. Depois edite, apague ou acrescente o que quiser.</div>
                <button class="btn btn-primary btn-padrao-setor">Usar atividades padrão</button>
              </div>` : '';

      const abaAtividades = `
        <div style="display:grid;grid-template-columns:1fr 320px;gap:16px;align-items:start">
          <div class="card" style="padding:0;overflow:hidden">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #f0f0f0">
              <div style="display:flex;align-items:center;gap:8px">
                <button id="btn-voltar-setor" style="display:flex;align-items:center;gap:4px;background:none;border:none;color:#3498db;cursor:pointer;font-size:0.82rem;font-weight:600;padding:0">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
                  Setores
                </button>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                <span style="font-weight:700;font-size:0.88rem;color:#1e293b">${labelSetor}</span>
              </div>
              <div style="display:flex;gap:6px">
              ${btnPadrao}
              <button class="btn btn-primary" id="btn-nova-atv" style="display:flex;align-items:center;gap:5px;font-size:0.82rem;padding:6px 14px">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                Nova
              </button>
              </div>
            </div>
            <div id="atv-lista" style="max-height:calc(100vh - 200px);overflow-y:auto">
              ${vazioPadrao}
              ${grupos.map(grupo => {
                const atvsGrupo = this._todasAtividades.filter(a => (a.grupo || 'Geral') === grupo);
                const prazo = cfg[grupo]?.prazo || '';
                const setor = cfg[grupo]?.setor || '';
                return `
                  <div class="atv-grupo-bloco">
                    <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 20px;background:#f8fafc;border-bottom:1px solid #e2e8f0;border-top:1px solid #e2e8f0">
                      <div style="display:flex;align-items:center;gap:8px">
                        <span style="font-weight:700;font-size:0.82rem;text-transform:uppercase;letter-spacing:.04em;color:#4a5568">${grupo}</span>
                        <span style="color:#a0aec0;font-weight:400;font-size:0.78rem">(${atvsGrupo.length})</span>
                        ${prazo ? `<span style="font-size:0.7rem;font-weight:700;color:#2b6cb0;background:#ebf8ff;border:1px solid #bee3f8;padding:1px 8px;border-radius:10px">${prazo}</span>` : ''}
                        ${setor ? `<span style="font-size:0.7rem;font-weight:700;color:#276749;background:#f0fff4;border:1px solid #9ae6b4;padding:1px 8px;border-radius:10px">${setor}</span>` : ''}
                      </div>
                      <button class="btn btn-sm btn-excluir-grupo" data-grupo="${grupo}"
                        style="display:flex;align-items:center;gap:4px;background:#fff5f5;border-color:#fed7d7;color:#c53030;font-size:0.72rem;padding:3px 10px">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
                        Excluir grupo
                      </button>
                    </div>
                    ${atvsGrupo.map(a => `
                      <div style="display:flex;align-items:flex-start;justify-content:space-between;padding:11px 20px;border-bottom:1px solid #f7f7f7;gap:12px">
                        <div style="min-width:0;flex:1">
                          <div style="font-size:0.88rem;color:#2d3748">${a.nome}</div>
                          ${a.descricao ? `<div style="font-size:0.76rem;color:#a0aec0;margin-top:3px;line-height:1.4;white-space:pre-wrap;word-break:break-word">${a.descricao}</div>` : ''}
                        </div>
                        <div style="display:flex;gap:5px;flex-shrink:0;margin-top:2px">
                          <button class="btn btn-sm btn-editar-atv"
                            data-id="${a.id}" data-nome="${a.nome.replace(/"/g,'&quot;')}" data-grupo="${grupo}" data-descricao="${(a.descricao||'').replace(/"/g,'&quot;')}"
                            style="padding:4px 8px;background:#fefcbf;border-color:#f6e05e;color:#744210">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                          </button>
                          <button class="btn btn-sm btn-excluir-atv"
                            data-id="${a.id}" data-nome="${a.nome.replace(/"/g,'&quot;')}"
                            style="padding:4px 8px;background:#fff5f5;border-color:#fed7d7;color:#c53030">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                          </button>
                        </div>
                      </div>`).join('')}
                  </div>`;
              }).join('')}
              ${grupos.length === 0 ? '<div style="padding:40px;text-align:center;color:#718096">Nenhuma atividade cadastrada</div>' : ''}
            </div>
          </div>

          <!-- Formulário -->
          <div class="card" style="position:sticky;top:0">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:16px">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#3498db" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              <span id="atv-form-titulo" style="font-weight:700;text-transform:uppercase;font-size:0.75rem;color:#718096;letter-spacing:.05em">Nova Atividade</span>
            </div>
            <input type="hidden" id="atv-id">
            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Nome da atividade *</label>
              <input id="atv-nome" type="text" placeholder="Ex: Banco"
                style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
            </div>
            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Grupo</label>
              <input id="atv-grupo" type="text" placeholder="Ex: Conciliação" list="atv-grupos-list"
                style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              <datalist id="atv-grupos-list">
                ${grupos.map(g => `<option value="${g}">`).join('')}
              </datalist>
            </div>
            <div style="margin-bottom:20px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">
                Descrição <span style="color:#a0aec0;font-weight:400">(opcional)</span>
              </label>
              <textarea id="atv-descricao" rows="3" placeholder="Ex: Conciliar os extratos bancários com o razão contábil do mês..."
                style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;resize:vertical;font-family:inherit;box-sizing:border-box"></textarea>
            </div>
            <div style="margin-bottom:20px;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden">
              <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:#f8fafc;border-bottom:1px solid #e2e8f0">
                <span style="font-size:0.78rem;font-weight:700;color:#4a5568">Prazo por Regime <span style="color:#a0aec0;font-weight:400">(opcional)</span></span>
                <button id="btn-add-excecao-regime" type="button"
                  style="font-size:0.72rem;color:#3498db;background:none;border:none;cursor:pointer;font-weight:700;padding:0">+ Adicionar</button>
              </div>
              <div id="atv-excecoes-lista" style="padding:8px 12px;display:flex;flex-direction:column;gap:6px;min-height:32px">
                <div style="font-size:0.76rem;color:#a0aec0">Nenhuma exceção cadastrada</div>
              </div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-primary" id="btn-salvar-atv" style="display:flex;align-items:center;justify-content:center;gap:6px;flex:1;padding:10px">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                Salvar
              </button>
              <button class="btn" id="btn-limpar-atv" style="padding:10px 16px">Limpar</button>
            </div>
          </div>
        </div>`;

      const abaGrupos = `
        <div class="card" style="padding:0;overflow:hidden">
          <div style="padding:14px 20px;border-bottom:1px solid #f0f0f0;display:flex;align-items:center;gap:8px">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#718096" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span style="font-weight:700;text-transform:uppercase;font-size:0.75rem;color:#718096;letter-spacing:.05em">Grupos & Prazos</span>
          </div>
          <datalist id="setores-list">
            <option value="Contabilidade">
            <option value="Fiscal">
            <option value="Financeiro">
            <option value="Departamento Pessoal">
            <option value="Societário">
            <option value="Legalização">
          </datalist>
          ${grupos.length === 0 ? '<div style="padding:40px;text-align:center;color:#718096">Nenhum grupo cadastrado</div>' : ''}
          ${grupos.map(grupo => {
            const atvsGrupo = this._todasAtividades.filter(a => (a.grupo || 'Geral') === grupo);
            const prazo = cfg[grupo]?.prazo || '';
            const setor = cfg[grupo]?.setor || '';
            const dia   = cfg[grupo]?.dia_limite || '';
            const mesL  = cfg[grupo]?.mes_limite ?? 1;
            return `
              <div style="display:flex;align-items:center;gap:12px;padding:14px 20px;border-bottom:1px solid #f0f0f0;flex-wrap:wrap">
                <div style="flex:1;min-width:160px">
                  <div style="font-size:0.7rem;font-weight:600;color:#a0aec0;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Nome do grupo</div>
                  <input class="grupo-nome-input" data-original="${grupo}"
                    value="${grupo}"
                    style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.88rem;font-weight:600;color:#2d3748">
                </div>
                <div style="min-width:150px">
                  <div style="font-size:0.7rem;font-weight:600;color:#a0aec0;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Setor</div>
                  <input class="grupo-setor-input" data-grupo="${grupo}"
                    value="${setor}" placeholder="Ex: Contabilidade" list="setores-list"
                    style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.85rem;color:#4a5568;background:#fff">
                </div>
                <div style="min-width:140px">
                  <div style="font-size:0.7rem;font-weight:600;color:#a0aec0;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Prazo / Frequência</div>
                  <select class="grupo-prazo-select" data-grupo="${grupo}"
                    style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.85rem;color:#4a5568;background:#fff">
                    <option value="">— Sem prazo —</option>
                    ${_PRAZOS.map(p => `<option value="${p}"${prazo === p ? ' selected' : ''}>${p}</option>`).join('')}
                  </select>
                </div>
                <div class="grupo-limite" style="min-width:210px;visibility:${!prazo || prazo === 'Mensal' ? 'visible' : 'hidden'}">
                  <div style="font-size:0.7rem;font-weight:600;color:#a0aec0;text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px">Dia limite</div>
                  <div style="display:flex;gap:6px">
                    <input type="number" min="1" max="31" class="grupo-dia-input" value="${dia}" placeholder="Dia" aria-label="Dia limite"
                      style="width:64px;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.85rem;color:#4a5568;background:#fff">
                    <select class="grupo-mes-select" aria-label="Mês do dia limite"
                      style="flex:1;padding:8px 10px;border:1px solid #e2e8f0;border-radius:7px;font-size:0.85rem;color:#4a5568;background:#fff">
                      ${['do mesmo mês', 'do mês seguinte', 'de 2 meses depois'].map((t, i) => `<option value="${i}"${mesL === i ? ' selected' : ''}>${t}</option>`).join('')}
                    </select>
                  </div>
                </div>
                <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
                  <div style="font-size:0.7rem;color:#a0aec0">${atvsGrupo.length} atividade${atvsGrupo.length !== 1 ? 's' : ''}</div>
                  <button class="btn btn-primary btn-sm btn-salvar-grupo" data-original="${grupo}"
                    style="display:flex;align-items:center;gap:5px;padding:6px 14px;font-size:0.8rem;white-space:nowrap">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
                    Salvar
                  </button>
                </div>
              </div>`;
          }).join('')}
        </div>`;

      return `
        <div>
          <div style="display:flex;gap:8px;margin-bottom:16px">
            <button class="atv-subtab-btn" data-subtab="atividades"
              style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid ${subtab==='atividades'?'#3498db':'#e2e8f0'};background:${subtab==='atividades'?'#3498db':'#fff'};color:${subtab==='atividades'?'#fff':'#4a5568'};font-weight:600;cursor:pointer;font-size:0.85rem">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              Atividades
            </button>
            <button class="atv-subtab-btn" data-subtab="grupos"
              style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid ${subtab==='grupos'?'#3498db':'#e2e8f0'};background:${subtab==='grupos'?'#3498db':'#fff'};color:${subtab==='grupos'?'#fff':'#4a5568'};font-weight:600;cursor:pointer;font-size:0.85rem">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
              Grupos & Prazos
            </button>
          </div>
          <div id="atv-sub-atividades" style="display:${subtab==='atividades'?'':'none'}">${abaAtividades}</div>
          <div id="atv-sub-grupos"     style="display:${subtab==='grupos'?'':'none'}">${abaGrupos}</div>
        </div>`;
    } catch { return `<div class="loading">Erro ao carregar atividades</div>`; }
  }

  configurarEventosAtividades() {
    // ── Navegação de setores ───────────────────────────────────────────────
    document.querySelectorAll('.atv-setor-card').forEach(card => {
      card.addEventListener('click', () => {
        this._atvSetor = card.dataset.setor;
        this._atvSubtab = 'atividades';
        this.renderizarConteudo();
      });
      card.addEventListener('mouseenter', () => { card.style.boxShadow = '0 4px 16px rgba(0,0,0,.08)'; });
      card.addEventListener('mouseleave', () => { card.style.boxShadow = ''; });
    });

    document.getElementById('btn-novo-setor')?.addEventListener('click', () => {
      const nome = prompt('Nome do novo setor (ex: Fiscal, Laboral):')?.trim();
      if (!nome) return;
      const lista = this._getSetoresPersonalizados();
      if (!lista.includes(nome)) { lista.push(nome); this._saveSetoresPersonalizados(lista); }
      this.renderizarConteudo();
    });

    document.getElementById('btn-voltar-setor')?.addEventListener('click', () => {
      this._atvSetor = null;
      this.renderizarConteudo();
    });

    document.querySelectorAll('.btn-padrao-setor').forEach(btn => btn.addEventListener('click', async () => {
      const setor = this._atvSetor;
      if (!confirm(`Acrescentar ao setor "${setor}" os grupos padrão que ele ainda não tem?\n\nNada do que já existe é alterado. As atividades novas passam a valer para todas as empresas que atendem este setor.`)) return;
      document.querySelectorAll('.btn-padrao-setor').forEach(b => { b.disabled = true; });
      try {
        const r = await this.api('/api/modelo-padrao/aplicar', { method: 'POST', body: JSON.stringify({ setor }) });
        await this._sincronizarConfigConta();
        const partes = [r.grupos_criados.length
          ? `${r.atividades_criadas} atividades em ${r.grupos_criados.length} grupos: ${r.grupos_criados.join(', ')}.`
          : 'Nenhum grupo novo: este setor já tem todos os grupos padrão.'];
        if (r.grupos_ignorados.length) partes.push(`Mantidos como estavam (já existiam): ${r.grupos_ignorados.join(', ')}.`);
        alert(partes.join('\n\n'));
      } catch (e) { alert('Erro: ' + e.message); }
      this.renderizarConteudo();
    }));

    // Sub-tabs
    document.querySelectorAll('.atv-subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        this._atvSubtab = btn.dataset.subtab;
        document.getElementById('atv-sub-atividades').style.display = this._atvSubtab === 'atividades' ? '' : 'none';
        document.getElementById('atv-sub-grupos').style.display     = this._atvSubtab === 'grupos'     ? '' : 'none';
        document.querySelectorAll('.atv-subtab-btn').forEach(b => {
          const ativo = b.dataset.subtab === this._atvSubtab;
          b.style.background   = ativo ? '#3498db' : '#fff';
          b.style.borderColor  = ativo ? '#3498db' : '#e2e8f0';
          b.style.color        = ativo ? '#fff'    : '#4a5568';
        });
      });
    });

    // Dia limite só faz sentido para grupos mensais
    document.querySelectorAll('.grupo-prazo-select').forEach(sel => sel.addEventListener('change', () => {
      sel.closest('div[style*="border-bottom"]').querySelector('.grupo-limite').style.visibility =
        !sel.value || sel.value === 'Mensal' ? 'visible' : 'hidden';
    }));

    // Salvar grupo (nome + prazo)
    document.querySelectorAll('.btn-salvar-grupo').forEach(btn => {
      btn.addEventListener('click', async () => {
        const original  = btn.dataset.original;
        const row       = btn.closest('div[style*="border-bottom"]');
        const novoNome  = row.querySelector('.grupo-nome-input').value.trim();
        const novoPrazo = row.querySelector('.grupo-prazo-select').value;
        const novoSetor = (row.querySelector('.grupo-setor-input')?.value || '').trim();
        const novoDia   = !novoPrazo || novoPrazo === 'Mensal' ? row.querySelector('.grupo-dia-input').value.trim() : '';
        if (!novoNome) { alert('O nome do grupo não pode ficar vazio'); return; }
        if (novoDia && !(Number.isInteger(+novoDia) && +novoDia >= 1 && +novoDia <= 31)) { alert('O dia limite precisa ser de 1 a 31'); return; }

        // Prazo + Setor: salvar em localStorage
        const cfg = this._carregarGruposConfig();
        // Se renomeou, migrar chave primeiro
        if (novoNome !== original) {
          cfg[novoNome] = { ...(cfg[original] || {}), ...(cfg[novoNome] || {}) };
          delete cfg[original];
        }
        cfg[novoNome] = cfg[novoNome] || {};
        if (novoPrazo) cfg[novoNome].prazo = novoPrazo; else delete cfg[novoNome].prazo;
        if (novoSetor) cfg[novoNome].setor = novoSetor; else delete cfg[novoNome].setor;
        if (novoDia) {
          cfg[novoNome].dia_limite = +novoDia;
          cfg[novoNome].mes_limite = +row.querySelector('.grupo-mes-select').value;
        } else { delete cfg[novoNome].dia_limite; delete cfg[novoNome].mes_limite; }
        if (!Object.keys(cfg[novoNome]).length) delete cfg[novoNome];
        this._salvarGruposConfig(cfg);

        // Renomear: atualizar todas as atividades do grupo
        if (novoNome !== original) {
          const atvsGrupo = (this._todasAtividades || []).filter(a => (a.grupo || 'Geral') === original);
          if (!atvsGrupo.length || confirm(`Renomear "${original}" para "${novoNome}" em ${atvsGrupo.length} atividade(s)?`)) {
            try {
              await Promise.all(atvsGrupo.map(a =>
                this.api(`/api/atividades/${a.id}`, { method: 'PUT', body: JSON.stringify({ grupo: novoNome }) })
              ));
            } catch (e) { alert('Erro ao renomear: ' + e.message); return; }
          } else return;
        }

        await this.mudarTab('atividades');
      });
    });

    const limparForm = () => {
      document.getElementById('atv-id').value = '';
      document.getElementById('atv-nome').value = '';
      document.getElementById('atv-grupo').value = '';
      document.getElementById('atv-descricao').value = '';
      document.getElementById('atv-form-titulo').textContent = 'Nova Atividade';
      document.getElementById('atv-nome').focus();
      this._atvExcecoesTemp = [];
      this._renderAtvExcecoes([]);
    };

    document.getElementById('btn-nova-atv')?.addEventListener('click', limparForm);
    document.getElementById('btn-limpar-atv')?.addEventListener('click', limparForm);

    // Salvar (criar ou editar)
    document.getElementById('btn-salvar-atv')?.addEventListener('click', async () => {
      const id = document.getElementById('atv-id').value;
      const nome = document.getElementById('atv-nome').value.trim();
      const grupo = document.getElementById('atv-grupo').value.trim() || 'Geral';
      const descricao = document.getElementById('atv-descricao').value.trim() || null;
      if (!nome) { alert('Nome da atividade é obrigatório'); return; }
      try {
        let savedId = id;
        if (id) {
          await this.api(`/api/atividades/${id}`, { method: 'PUT', body: JSON.stringify({ nome, grupo, descricao }) });
        } else {
          const nova = await this.api('/api/atividades', { method: 'POST', body: JSON.stringify({ nome, grupo, descricao }) });
          savedId = nova?.id ? String(nova.id) : null;
        }
        // Persiste exceções de regime para esta atividade
        if (savedId) {
          const regimesCfg = this._carregarAtividadeRegimes();
          const excecoes = (this._atvExcecoesTemp || []).filter(ex => ex.regime && ex.prazo);
          if (excecoes.length) regimesCfg[savedId] = excecoes;
          else delete regimesCfg[savedId];
          this._salvarAtividadeRegimes(regimesCfg);
        }
        // Herda setor do contexto atual para o grupo (se novo grupo ou sem setor)
        if (this._atvSetor && this._atvSetor !== '__sem_setor__') {
          const cfg = this._carregarGruposConfig();
          if (!cfg[grupo]?.setor) {
            cfg[grupo] = { ...(cfg[grupo] || {}), setor: this._atvSetor };
            this._salvarGruposConfig(cfg);
          }
        }
        await this.mudarTab('atividades');
      } catch (e) { alert('Erro ao salvar: ' + e.message); }
    });

    // Editar — preenche o formulário e carrega exceções de regime
    document.querySelectorAll('.btn-editar-atv').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('atv-id').value = btn.dataset.id;
        document.getElementById('atv-nome').value = btn.dataset.nome;
        document.getElementById('atv-grupo').value = btn.dataset.grupo;
        document.getElementById('atv-descricao').value = btn.dataset.descricao || '';
        document.getElementById('atv-form-titulo').textContent = 'Editar Atividade';
        document.getElementById('atv-nome').focus();
        const regimesCfg = this._carregarAtividadeRegimes();
        this._atvExcecoesTemp = [...(regimesCfg[btn.dataset.id] || [])];
        this._renderAtvExcecoes(this._atvExcecoesTemp);
      });
    });

    // Botão "+ Adicionar" exceção de regime
    document.getElementById('btn-add-excecao-regime')?.addEventListener('click', e => {
      e.stopPropagation();
      if (!this._atvExcecoesTemp) this._atvExcecoesTemp = [];
      this._atvExcecoesTemp.push({ regime: this._REGIMES[0], prazo: 'Mensal' });
      this._renderAtvExcecoes(this._atvExcecoesTemp);
    });

    // Excluir atividade individual
    document.querySelectorAll('.btn-excluir-atv').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm(`Excluir "${btn.dataset.nome}"?`)) return;
        try {
          await this.api(`/api/atividades/${btn.dataset.id}`, { method: 'PUT', body: JSON.stringify({ ativo: 0 }) });
          await this.mudarTab('atividades');
        } catch (e) { alert('Erro: ' + e.message); }
      });
    });

    // Excluir grupo inteiro
    document.querySelectorAll('.btn-excluir-grupo').forEach(btn => {
      btn.addEventListener('click', async () => {
        const grupo = btn.dataset.grupo;
        const atvsGrupo = this._todasAtividades.filter(a => (a.grupo || 'Geral') === grupo);
        if (!confirm(`Excluir o grupo "${grupo}" e suas ${atvsGrupo.length} atividade(s)?`)) return;
        try {
          await Promise.all(atvsGrupo.map(a =>
            this.api(`/api/atividades/${a.id}`, { method: 'PUT', body: JSON.stringify({ ativo: 0 }) })
          ));
          await this.mudarTab('atividades');
        } catch (e) { alert('Erro: ' + e.message); }
      });
    });
  }

  // ── Empresas ──────────────────────────────────────────────────────────────
  _REGIMES = ['Simples Nacional','Lucro Presumido','Lucro Real','MEI','Outro','Imune/Isento'];

  async renderEmpresas() {
    try {
      const empresas = await this.api('/api/empresas/todas');
      this._todasEmpresas = empresas;
      this._filtroMov = 'todos';
      this._filtroAtivo = 'ativas';
      this._filtroRegime = '';
      this._filtroSegmento = '';
      this._filtroTexto = '';
      const segmentos = [...new Set(empresas.map(e => e.segmento).filter(Boolean))].sort();

      return `
        <div class="card" style="padding:16px 20px;margin-bottom:12px">
          <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
            <div style="flex:1;position:relative;display:flex;align-items:center">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:12px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input id="emp-search" type="text" placeholder="Filtrar por nome, código, CNPJ, município..."
                style="width:100%;padding:9px 12px 9px 36px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem" autocomplete="off">
            </div>
            <button class="btn btn-primary" id="btn-nova-empresa" style="display:flex;align-items:center;gap:6px;white-space:nowrap;padding:9px 18px">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              Nova Empresa
            </button>
          </div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
            <span style="font-size:0.8rem;color:#718096;font-weight:600">Filtros:</span>
            <div style="display:flex;gap:4px">
              <button class="btn btn-sm emp-filtro-mov" data-mov="todos"
                style="padding:4px 12px;font-size:0.78rem;background:#3498db;color:white;border-color:#3498db">Todos</button>
              <button class="btn btn-sm emp-filtro-mov" data-mov="com"
                style="display:flex;align-items:center;gap:5px;padding:4px 12px;font-size:0.78rem">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                Com movimento
              </button>
              <button class="btn btn-sm emp-filtro-mov" data-mov="sem"
                style="display:flex;align-items:center;gap:5px;padding:4px 12px;font-size:0.78rem">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>
                Sem movimento
              </button>
            </div>
            <div style="display:flex;gap:4px">
              <button class="btn btn-sm emp-filtro-ativo" data-ativo="ativas"
                style="padding:4px 12px;font-size:0.78rem;background:#3498db;color:white;border-color:#3498db">Ativas</button>
              <button class="btn btn-sm emp-filtro-ativo" data-ativo="desativadas"
                style="padding:4px 12px;font-size:0.78rem">Desativadas</button>
              <button class="btn btn-sm emp-filtro-ativo" data-ativo="todas"
                style="padding:4px 12px;font-size:0.78rem">Todas</button>
            </div>
            <select id="emp-filtro-regime" style="padding:5px 10px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.8rem">
              <option value="">Todos os Regimes</option>
              ${this._REGIMES.map(r => `<option value="${r}">${r}</option>`).join('')}
            </select>
            <select id="emp-filtro-segmento" style="padding:5px 10px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.8rem">
              <option value="">Todos os Segmentos</option>
              ${segmentos.map(s => `<option value="${s}">${s}</option>`).join('')}
            </select>
            <button id="btn-limpar-filtros" class="btn btn-sm"
              style="padding:4px 12px;font-size:0.78rem;color:#718096">✕ Limpar filtros</button>
          </div>
        </div>

        <div id="emp-lista-wrapper" class="card" style="padding:0;overflow:hidden">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 20px;border-bottom:1px solid #f0f0f0">
            <div style="display:flex;align-items:center;gap:8px">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#718096" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="1"/><path d="M16 3H8a1 1 0 0 0-1 1v3h10V4a1 1 0 0 0-1-1z"/></svg>
              <span style="font-weight:700;text-transform:uppercase;font-size:0.75rem;color:#718096;letter-spacing:.05em">Empresas Cadastradas</span>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <button id="btn-excluir-selecionadas" class="btn btn-sm"
                style="display:none;background:#fff5f5;border-color:#fed7d7;color:#c53030;font-size:0.78rem;display:none;align-items:center;gap:5px">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
                Desativar selecionadas (<span id="count-sel">0</span>)
              </button>
              <span id="emp-count" style="font-size:0.8rem;color:#718096">-- de ${empresas.length}</span>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:36px 80px 1fr 155px 130px 145px 110px 75px;padding:8px 20px;background:#f8fafc;border-bottom:1px solid #f0f0f0">
            <div><input type="checkbox" id="emp-select-all" title="Selecionar todos"></div>
            ${['Código','Nome','CNPJ','Regime','Município','Movimento','Ações'].map(h =>
              `<span style="font-size:0.7rem;font-weight:700;text-transform:uppercase;color:#a0aec0">${h}</span>`).join('')}
          </div>
          <div id="emp-tbody" style="max-height:calc(100vh - 340px);overflow-y:auto"></div>
        </div>

        <div id="emp-form-wrapper" style="display:none">
          <div class="card" style="max-width:720px">
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:20px">
              <button class="btn btn-sm" id="btn-voltar-emp">← Voltar</button>
              <span id="emp-form-titulo" style="font-weight:700;text-transform:uppercase;font-size:0.8rem;color:#718096;letter-spacing:.05em">Nova Empresa</span>
            </div>
            <input type="hidden" id="emp-id">

            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Nome da Empresa *</label>
              <input id="emp-nome" type="text" placeholder="Ex: BRAVO DISTRIBUIDORA LTDA"
                style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px">
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Código Interno</label>
                <input id="emp-codigo" type="text" placeholder="Ex: BRV001"
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              </div>
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">CNPJ</label>
                <input id="emp-cnpj" type="text" placeholder="00.000.000/0000-00"
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px">
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">
                  Inscrição Estadual
                  <span id="ie-isento-badge" style="display:none;background:#fef3c7;color:#d97706;padding:1px 7px;border-radius:10px;font-size:0.72rem;font-weight:600;margin-left:6px">Isento</span>
                </label>
                <input id="emp-ie" type="text" placeholder="0 (Isento) ou número da IE..."
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              </div>
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Regime Tributário</label>
                <select id="emp-regime" style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
                  <option value="">— Selecionar —</option>
                  ${this._REGIMES.map(r => `<option value="${r}">${r}</option>`).join('')}
                </select>
              </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-bottom:14px">
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Município</label>
                <input id="emp-municipio" type="text" placeholder="Ex: Cuiabá - MT"
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              </div>
              <div>
                <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Segmento / Atividade</label>
                <input id="emp-segmento" type="text" placeholder="Ex: Comércio Varejista, Prest. de Serviços..."
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
              </div>
            </div>

            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">E-mail</label>
              <input id="emp-email" type="email" placeholder="contato@empresa.com.br" autocomplete="off"
                style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
            </div>

            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">
                Empresa Matriz <span style="color:#718096;font-weight:400">(opcional — preencha se esta empresa é uma filial)</span>
              </label>
              <div style="position:relative">
                <input id="emp-matriz-search" type="text" placeholder="Buscar empresa matriz..." autocomplete="off"
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem">
                <div id="emp-matriz-results" class="search-results" style="position:absolute;top:100%;left:0;right:0;z-index:100"></div>
              </div>
              <div id="emp-matriz-sel" style="display:none;margin-top:6px;padding:8px 12px;background:#ebf8ff;border:1px solid #bee3f8;border-radius:6px;align-items:center;justify-content:space-between">
                <span id="emp-matriz-nome" style="font-size:0.85rem;color:#2b6cb0;font-weight:600"></span>
                <button id="btn-remover-matriz" style="background:none;border:none;color:#c53030;cursor:pointer;font-size:1.1rem;line-height:1">×</button>
              </div>
              <input type="hidden" id="emp-matriz-id">
            </div>

            <div id="emp-filiais-section" style="display:none;margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:6px">
                Filiais desta Empresa <span style="color:#718096;font-weight:400">(empresas vinculadas a ela como filial)</span>
              </label>
              <div id="emp-filiais-lista" style="margin-bottom:8px"></div>
              <div style="position:relative">
                <input id="emp-filiais-search" type="text" placeholder="Buscar empresa para adicionar como filial..."
                  style="width:100%;padding:10px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.9rem" autocomplete="off">
                <div id="emp-filiais-results" class="search-results" style="position:absolute;top:100%;left:0;right:0;z-index:100"></div>
              </div>
            </div>

            <div style="margin-bottom:14px">
              <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:6px">
                Setores atendidos <span style="color:#718096;font-weight:400">(sem nenhum marcado = todos os setores)</span>
              </label>
              <div id="emp-setores-box">${this._checksSetoresHtml('emp-setor-chk')}</div>
              <div style="font-size:0.72rem;color:#a0aec0;margin-top:4px">Atividades de setores não marcados não aparecem no checklist desta empresa nem contam no %.</div>
            </div>

            <div style="margin-bottom:20px;display:flex;align-items:center;gap:10px">
              <label class="toggle-ativo">
                <input id="emp-com-movimento" type="checkbox">
                <span class="toggle-slider"></span>
              </label>
              <span style="font-size:0.88rem;color:#4a5568">Com movimento
                <span style="color:#718096;font-size:0.78rem">(empresa ativa com movimentações)</span></span>
            </div>

            <div style="display:flex;gap:10px">
              <button class="btn btn-primary" id="btn-salvar-empresa" style="padding:10px 24px;display:flex;align-items:center;gap:6px">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="1"/><path d="M16 3H8a1 1 0 0 0-1 1v3h10V4a1 1 0 0 0-1-1z"/></svg>
                <span id="btn-emp-txt">Criar Empresa</span>
              </button>
              <button class="btn" id="btn-cancelar-empresa" style="padding:10px 24px">Cancelar</button>
            </div>
          </div>
        </div>`;
    } catch { return `<div class="loading">Erro ao carregar empresas</div>`; }
  }

  _renderEmpresaLinha(e) {
    return `
      <div class="emp-row" style="display:grid;grid-template-columns:36px 80px 1fr 155px 130px 145px 110px 75px;align-items:center;padding:11px 20px;border-bottom:1px solid #f7f7f7;${e.ativo ? '' : 'opacity:.55'}">
        <div><input type="checkbox" class="emp-check" data-id="${e.id}"></div>
        <div><span style="background:#edf2f7;color:#4a5568;padding:2px 8px;border-radius:4px;font-size:0.73rem;font-weight:700">${e.codigo_interno || '-'}</span></div>
        <div>
          <div style="font-weight:600;font-size:0.86rem">${e.nome}</div>
          <div style="font-size:0.72rem;color:#718096">${e.segmento || ''}</div>
        </div>
        <div style="font-size:0.8rem;color:#4a5568">${e.cnpj || '-'}</div>
        <div>${e.regime_tributario ? `<span style="background:#ebf8ff;color:#2b6cb0;padding:2px 8px;border-radius:12px;font-size:0.72rem;font-weight:600">${e.regime_tributario}</span>` : '-'}</div>
        <div style="font-size:0.8rem;color:#4a5568">${e.municipio || '-'}</div>
        <div style="font-size:0.8rem">${e.com_movimento ? '<span style="color:#27ae60">● Com mov.</span>' : '<span style="color:#a0aec0">○ Sem mov.</span>'}</div>
        <div style="display:flex;gap:4px">
          <button class="btn btn-sm btn-editar-emp" data-id="${e.id}"
            style="padding:4px 8px;background:#fefcbf;border-color:#f6e05e;color:#744210;display:flex;align-items:center" title="Editar">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          </button>
          <button class="btn btn-sm btn-toggle-ativo-emp" data-id="${e.id}" data-nome="${e.nome.replace(/"/g,'')}" data-ativo="${e.ativo ? 1 : 0}"
            style="padding:3px 9px;border-radius:12px;font-size:0.68rem;font-weight:700;display:flex;align-items:center;gap:4px;white-space:nowrap;
            ${e.ativo ? 'background:#f0fdf4;border-color:#bbf7d0;color:#16a34a' : 'background:#f8fafc;border-color:#e2e8f0;color:#94a3b8'}"
            title="${e.ativo ? 'Clique para desativar' : 'Clique para reativar'}">
            <span style="width:6px;height:6px;border-radius:50%;background:currentColor;flex-shrink:0"></span>${e.ativo ? 'Ativa' : 'Desativada'}
          </button>
        </div>
      </div>`;
  }

  _filtrarEmpresas() {
    const txt = this._filtroTexto.toLowerCase();
    return (this._todasEmpresas || []).filter(e => {
      if (this._filtroAtivo === 'ativas' && !e.ativo) return false;
      if (this._filtroAtivo === 'desativadas' && e.ativo) return false;
      if (txt && !`${e.nome} ${e.codigo_interno} ${e.cnpj} ${e.municipio}`.toLowerCase().includes(txt)) return false;
      if (this._filtroMov === 'com' && !e.com_movimento) return false;
      if (this._filtroMov === 'sem' && e.com_movimento) return false;
      if (this._filtroRegime && e.regime_tributario !== this._filtroRegime) return false;
      if (this._filtroSegmento && e.segmento !== this._filtroSegmento) return false;
      return true;
    });
  }

  _renderizarLista() {
    const lista = this._filtrarEmpresas();
    const tbody = document.getElementById('emp-tbody');
    const count = document.getElementById('emp-count');
    if (!tbody) return;
    tbody.innerHTML = lista.length
      ? lista.map(e => this._renderEmpresaLinha(e)).join('')
      : '<div style="padding:40px;text-align:center;color:#718096">Nenhuma empresa encontrada</div>';
    if (count) count.textContent = `${lista.length} de ${this._todasEmpresas.length}`;
    this._bindLinhaEventos();
  }

  _bindLinhaEventos() {
    document.querySelectorAll('.emp-check').forEach(cb => {
      cb.addEventListener('change', () => {
        const sels = document.querySelectorAll('.emp-check:checked');
        const btn = document.getElementById('btn-excluir-selecionadas');
        const cnt = document.getElementById('count-sel');
        if (btn) btn.style.display = sels.length ? 'inline-flex' : 'none';
        if (cnt) cnt.textContent = sels.length;
      });
    });

    document.querySelectorAll('.btn-editar-emp').forEach(btn => {
      btn.addEventListener('click', () => {
        const emp = this._todasEmpresas.find(e => e.id == btn.dataset.id);
        if (!emp) return;
        this._preencherFormEmpresa(emp);
        this._mostrarFormEmpresa();
      });
    });

    document.querySelectorAll('.btn-toggle-ativo-emp').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ativoAtual = btn.dataset.ativo === '1';
        const novoAtivo = ativoAtual ? 0 : 1;
        const msg = ativoAtual
          ? `Desativar "${btn.dataset.nome}"? Ela deixa de contar nas pendências e no % de progresso, mas o cadastro é mantido.`
          : `Reativar "${btn.dataset.nome}"? Ela volta a contar nas pendências e no % de progresso.`;
        if (!confirm(msg)) return;
        try {
          await this.api(`/api/empresas/${btn.dataset.id}`, { method: 'PUT', body: JSON.stringify({ ativo: novoAtivo }) });
          const emp = this._todasEmpresas.find(e => e.id == btn.dataset.id);
          if (emp) emp.ativo = novoAtivo;
          this._renderizarLista();
        } catch (e) { alert('Erro: ' + e.message); }
      });
    });
  }

  _mostrarFormEmpresa() {
    document.getElementById('emp-lista-wrapper').style.display = 'none';
    document.getElementById('emp-form-wrapper').style.display = 'block';
  }

  _mostrarListaEmpresas() {
    document.getElementById('emp-lista-wrapper').style.display = 'block';
    document.getElementById('emp-form-wrapper').style.display = 'none';
  }

  _preencherFormEmpresa(emp) {
    document.getElementById('emp-id').value = emp.id;
    document.getElementById('emp-nome').value = emp.nome || '';
    document.getElementById('emp-codigo').value = emp.codigo_interno || '';
    document.getElementById('emp-cnpj').value = emp.cnpj || '';
    document.getElementById('emp-ie').value = emp.inscricao_estadual || '';
    document.getElementById('emp-regime').value = emp.regime_tributario || '';
    document.getElementById('emp-municipio').value = emp.municipio || '';
    document.getElementById('emp-segmento').value = emp.segmento || '';
    document.getElementById('emp-email').value = emp.email || '';
    document.getElementById('emp-com-movimento').checked = !!emp.com_movimento;
    const setoresEmp = new Set((Array.isArray(emp.setores) ? emp.setores : []).map(s => s.toLowerCase()));
    document.querySelectorAll('.emp-setor-chk').forEach(c => { c.checked = setoresEmp.has(c.value.toLowerCase()); });
    document.getElementById('emp-matriz-id').value = emp.matriz_id || '';
    document.getElementById('emp-form-titulo').textContent = 'Editar Empresa';
    // Aplicar máscara CNPJ ao pré-preencher
    const cnpjEl = document.getElementById('emp-cnpj');
    if (cnpjEl) cnpjEl.dispatchEvent(new Event('input'));
    // Badge isento
    const badge = document.getElementById('ie-isento-badge');
    if (badge) badge.style.display = emp.inscricao_estadual === '0' ? 'inline' : 'none';
    document.getElementById('btn-emp-txt').textContent = 'Salvar Alterações';

    const matrizSel = document.getElementById('emp-matriz-sel');
    if (emp.matriz_id) {
      const matriz = this._todasEmpresas.find(e => e.id === emp.matriz_id);
      if (matriz) {
        document.getElementById('emp-matriz-nome').textContent = matriz.nome;
        document.getElementById('emp-matriz-search').value = '';
        matrizSel.style.display = 'flex';
      }
    } else {
      matrizSel.style.display = 'none';
      document.getElementById('emp-matriz-search').value = '';
    }

    document.getElementById('emp-filiais-section').style.display = 'block';
    this._carregarFiliaisForm(emp.id);
  }

  async _carregarFiliaisForm(matrizId) {
    const lista = document.getElementById('emp-filiais-lista');
    if (!lista) return;
    lista.innerHTML = '<div style="color:#a0aec0;font-size:0.8rem;padding:4px 0">Carregando...</div>';
    try {
      const filiais = await this.api(`/api/empresas/${matrizId}/filiais`);
      if (!filiais.length) {
        lista.innerHTML = '<div style="color:#a0aec0;font-size:0.8rem;padding:4px 0">Nenhuma filial vinculada — use o campo abaixo para adicionar.</div>';
        return;
      }
      lista.innerHTML = filiais.map(f => `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid #f0f0f0">
          <div>
            <span style="font-size:0.85rem;font-weight:600">${f.nome}</span>
            ${f.codigo_interno ? `<span style="margin-left:6px;font-size:0.75rem;color:#718096">${f.codigo_interno}</span>` : ''}
          </div>
          <button class="btn-desv-filial" data-id="${f.id}"
            style="background:#fff5f5;border:1px solid #fed7d7;color:#c53030;border-radius:6px;padding:2px 8px;font-size:0.75rem;cursor:pointer">
            Remover
          </button>
        </div>`).join('');
      lista.querySelectorAll('.btn-desv-filial').forEach(btn => {
        btn.addEventListener('click', async () => {
          if (!confirm('Remover vínculo desta filial com a matriz?')) return;
          try {
            await this.api(`/api/empresas/${btn.dataset.id}`, { method: 'PUT', body: JSON.stringify({ matriz_id: null }) });
            const idx = this._todasEmpresas.findIndex(e => e.id == btn.dataset.id);
            if (idx >= 0) this._todasEmpresas[idx].matriz_id = null;
            await this._carregarFiliaisForm(matrizId);
          } catch (e) { alert('Erro ao remover: ' + e.message); }
        });
      });
    } catch (e) {
      lista.innerHTML = '<div style="color:#e53e3e;font-size:0.8rem">Erro ao carregar filiais.</div>';
    }
  }

  async _vincularFilial(filialId, matrizId, filialNome) {
    try {
      await this.api(`/api/empresas/${filialId}`, { method: 'PUT', body: JSON.stringify({ matriz_id: matrizId }) });
      const idx = this._todasEmpresas.findIndex(e => e.id == filialId);
      if (idx >= 0) this._todasEmpresas[idx].matriz_id = matrizId;
      await this._carregarFiliaisForm(matrizId);
    } catch (e) { alert('Erro ao vincular: ' + e.message); }
  }

  _limparFormEmpresa() {
    document.getElementById('emp-id').value = '';
    document.getElementById('emp-nome').value = '';
    document.getElementById('emp-codigo').value = '';
    document.getElementById('emp-cnpj').value = '';
    document.getElementById('emp-ie').value = '';
    document.getElementById('emp-regime').value = '';
    document.getElementById('emp-municipio').value = '';
    document.getElementById('emp-segmento').value = '';
    document.getElementById('emp-email').value = '';
    document.getElementById('emp-com-movimento').checked = false;
    document.querySelectorAll('.emp-setor-chk').forEach(c => { c.checked = false; });
    document.getElementById('emp-matriz-id').value = '';
    document.getElementById('emp-matriz-search').value = '';
    document.getElementById('emp-matriz-sel').style.display = 'none';
    document.getElementById('emp-filiais-section').style.display = 'none';
    document.getElementById('emp-filiais-lista').innerHTML = '';
    document.getElementById('emp-form-titulo').textContent = 'Nova Empresa';
    document.getElementById('btn-emp-txt').textContent = 'Criar Empresa';
  }

  configurarEventosEmpresas() {
    this._renderizarLista();

    // Pesquisa
    let tSearch;
    document.getElementById('emp-search')?.addEventListener('input', e => {
      clearTimeout(tSearch);
      tSearch = setTimeout(() => { this._filtroTexto = e.target.value.trim(); this._renderizarLista(); }, 250);
    });

    // Filtros de movimento
    document.querySelectorAll('.emp-filtro-mov').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.emp-filtro-mov').forEach(b => {
          b.style.background = ''; b.style.color = ''; b.style.borderColor = '';
        });
        btn.style.background = '#3498db'; btn.style.color = 'white'; btn.style.borderColor = '#3498db';
        this._filtroMov = btn.dataset.mov;
        this._renderizarLista();
      });
    });

    // Filtro de status (ativa/desativada)
    document.querySelectorAll('.emp-filtro-ativo').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.emp-filtro-ativo').forEach(b => {
          b.style.background = ''; b.style.color = ''; b.style.borderColor = '';
        });
        btn.style.background = '#3498db'; btn.style.color = 'white'; btn.style.borderColor = '#3498db';
        this._filtroAtivo = btn.dataset.ativo;
        this._renderizarLista();
      });
    });

    document.getElementById('emp-filtro-regime')?.addEventListener('change', e => {
      this._filtroRegime = e.target.value; this._renderizarLista();
    });
    document.getElementById('emp-filtro-segmento')?.addEventListener('change', e => {
      this._filtroSegmento = e.target.value; this._renderizarLista();
    });

    // Limpar todos os filtros
    document.getElementById('btn-limpar-filtros')?.addEventListener('click', () => {
      this._filtroTexto = '';
      this._filtroMov = 'todos';
      this._filtroAtivo = 'ativas';
      this._filtroRegime = '';
      this._filtroSegmento = '';
      document.getElementById('emp-search').value = '';
      document.getElementById('emp-filtro-regime').value = '';
      document.getElementById('emp-filtro-segmento').value = '';
      document.querySelectorAll('.emp-filtro-mov').forEach(b => {
        b.style.background = ''; b.style.color = ''; b.style.borderColor = '';
      });
      const btnTodos = document.querySelector('.emp-filtro-mov[data-mov="todos"]');
      if (btnTodos) { btnTodos.style.background = '#3498db'; btnTodos.style.color = 'white'; btnTodos.style.borderColor = '#3498db'; }
      document.querySelectorAll('.emp-filtro-ativo').forEach(b => {
        b.style.background = ''; b.style.color = ''; b.style.borderColor = '';
      });
      const btnAtivas = document.querySelector('.emp-filtro-ativo[data-ativo="ativas"]');
      if (btnAtivas) { btnAtivas.style.background = '#3498db'; btnAtivas.style.color = 'white'; btnAtivas.style.borderColor = '#3498db'; }
      this._renderizarLista();
    });

    // Select all
    document.getElementById('emp-select-all')?.addEventListener('change', e => {
      document.querySelectorAll('.emp-check').forEach(cb => { cb.checked = e.target.checked; cb.dispatchEvent(new Event('change')); });
    });

    // Desativar selecionadas
    document.getElementById('btn-excluir-selecionadas')?.addEventListener('click', async () => {
      const ids = [...document.querySelectorAll('.emp-check:checked')].map(cb => cb.dataset.id);
      if (!confirm(`Desativar ${ids.length} empresa(s)? Elas deixam de contar nas pendências e no % de progresso, mas o cadastro é mantido.`)) return;
      try {
        await Promise.all(ids.map(id => this.api(`/api/empresas/${id}`, { method: 'PUT', body: JSON.stringify({ ativo: 0 }) })));
        this._todasEmpresas.forEach(e => { if (ids.includes(String(e.id))) e.ativo = 0; });
        document.getElementById('btn-excluir-selecionadas').style.display = 'none';
        this._renderizarLista();
      } catch (e) { alert('Erro: ' + e.message); }
    });

    // Nova empresa
    document.getElementById('btn-nova-empresa')?.addEventListener('click', () => {
      this._limparFormEmpresa(); this._mostrarFormEmpresa();
    });

    // Voltar / Cancelar
    ['btn-voltar-emp','btn-cancelar-empresa'].forEach(id =>
      document.getElementById(id)?.addEventListener('click', () => this._mostrarListaEmpresas()));

    // Busca de matriz
    let tMatriz;
    document.getElementById('emp-matriz-search')?.addEventListener('input', e => {
      clearTimeout(tMatriz);
      const q = e.target.value.trim();
      if (q.length < 2) { document.getElementById('emp-matriz-results').classList.remove('show'); return; }
      tMatriz = setTimeout(async () => {
        const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
        const results = document.getElementById('emp-matriz-results');
        results.innerHTML = lista.map(e => `
          <div class="search-result-item" data-id="${e.id}" data-nome="${e.nome.replace(/"/g,'')}">
            <div class="result-nome">${e.nome}</div>
            <div class="result-info">${e.codigo_interno || ''}</div>
          </div>`).join('') || '<div class="search-result-item">Nenhuma encontrada</div>';
        results.querySelectorAll('.search-result-item[data-id]').forEach(item => {
          item.addEventListener('click', () => {
            document.getElementById('emp-matriz-id').value = item.dataset.id;
            document.getElementById('emp-matriz-nome').textContent = item.dataset.nome;
            document.getElementById('emp-matriz-sel').style.display = 'flex';
            document.getElementById('emp-matriz-search').value = '';
            results.classList.remove('show');
          });
        });
        results.classList.add('show');
      }, 300);
    });

    // Máscara CNPJ: XX.XXX.XXX/XXXX-XX
    document.getElementById('emp-cnpj')?.addEventListener('input', e => {
      let v = e.target.value.replace(/\D/g, '').slice(0, 14);
      if (v.length > 12) v = v.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
      else if (v.length > 8) v = v.replace(/^(\d{2})(\d{3})(\d{3})(\d{0,4})/, '$1.$2.$3/$4');
      else if (v.length > 5) v = v.replace(/^(\d{2})(\d{3})(\d{0,3})/, '$1.$2.$3');
      else if (v.length > 2) v = v.replace(/^(\d{2})(\d{0,3})/, '$1.$2');
      e.target.value = v;
    });

    // Badge "Isento" quando IE = 0
    document.getElementById('emp-ie')?.addEventListener('input', e => {
      const badge = document.getElementById('ie-isento-badge');
      if (badge) badge.style.display = e.target.value.trim() === '0' ? 'inline' : 'none';
    });

    document.getElementById('btn-remover-matriz')?.addEventListener('click', () => {
      document.getElementById('emp-matriz-id').value = '';
      document.getElementById('emp-matriz-sel').style.display = 'none';
      document.getElementById('emp-matriz-search').value = '';
    });

    // Busca de filiais para vincular
    let tFiliais;
    document.getElementById('emp-filiais-search')?.addEventListener('input', e => {
      clearTimeout(tFiliais);
      const q = e.target.value.trim();
      if (q.length < 2) { document.getElementById('emp-filiais-results').classList.remove('show'); return; }
      tFiliais = setTimeout(async () => {
        const matrizId = parseInt(document.getElementById('emp-id').value);
        if (!matrizId) return;
        const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
        const results = document.getElementById('emp-filiais-results');
        results.innerHTML = lista
          .filter(e => e.id !== matrizId)
          .map(e => `
            <div class="search-result-item" data-id="${e.id}" data-nome="${e.nome.replace(/"/g,'')}">
              <div class="result-nome">${e.nome}</div>
              <div class="result-info">${e.codigo_interno || ''}</div>
            </div>`).join('') || '<div class="search-result-item">Nenhuma encontrada</div>';
        results.querySelectorAll('.search-result-item[data-id]').forEach(item => {
          item.addEventListener('click', async () => {
            results.classList.remove('show');
            document.getElementById('emp-filiais-search').value = '';
            await this._vincularFilial(parseInt(item.dataset.id), matrizId, item.dataset.nome);
          });
        });
        results.classList.add('show');
      }, 300);
    });

    // Salvar empresa
    document.getElementById('btn-salvar-empresa')?.addEventListener('click', async () => {
      const id = document.getElementById('emp-id').value;
      const nome = document.getElementById('emp-nome').value.trim();
      if (!nome) { alert('Nome é obrigatório'); return; }
      const payload = {
        nome,
        codigo_interno: document.getElementById('emp-codigo').value.trim(),
        cnpj: document.getElementById('emp-cnpj').value.trim(),
        inscricao_estadual: document.getElementById('emp-ie').value.trim(),
        regime_tributario: document.getElementById('emp-regime').value,
        municipio: document.getElementById('emp-municipio').value.trim(),
        segmento: document.getElementById('emp-segmento').value.trim(),
        email: document.getElementById('emp-email').value.trim(),
        com_movimento: document.getElementById('emp-com-movimento').checked ? 1 : 0,
        setores: this._setoresMarcados('emp-setor-chk'),
        matriz_id: parseInt(document.getElementById('emp-matriz-id').value) || null,
      };
      try {
        if (id) {
          await this.api(`/api/empresas/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
          const idx = this._todasEmpresas.findIndex(e => e.id == id);
          if (idx >= 0) this._todasEmpresas[idx] = { ...this._todasEmpresas[idx], ...payload, id: parseInt(id) };
        } else {
          const nova = await this.api('/api/empresas', { method: 'POST', body: JSON.stringify(payload) });
          this._todasEmpresas.unshift(nova);
        }
        this._mostrarListaEmpresas();
        this._renderizarLista();
      } catch (e) { alert('Erro ao salvar: ' + e.message); }
    });
  }

  // ── Colaboradores (CRUD completo) ─────────────────────────────────────────
  avatarColor(nome) {
    const cores = ['#4299e1','#48bb78','#ed8936','#9f7aea','#f56565','#38b2ac','#ed64a6','#667eea'];
    let h = 0;
    for (let i = 0; i < nome.length; i++) h = nome.charCodeAt(i) + h * 31;
    return cores[Math.abs(h) % cores.length];
  }

  async renderColaboradores() {
    try {
      const todos = await this.api('/api/colaboradores');
      const cols = todos.filter(c => c.ativo);
      this._colsPorId = Object.fromEntries(cols.map(c => [String(c.id), c]));
      this._colsFotoBase64 = '';
      this._removerFoto = false;
      return `
        <div style="display:flex;flex-direction:column;gap:16px">

          <!-- Lista de colaboradores -->
          <div class="card" style="padding:0;overflow:hidden">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 20px;border-bottom:1px solid #f0f0f0">
              <div style="display:flex;align-items:center;gap:8px">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#718096" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                <span style="font-weight:700;text-transform:uppercase;font-size:0.78rem;color:#718096;letter-spacing:.05em">Colaboradores</span>
              </div>
              <button class="btn btn-primary" id="btn-novo-col" style="display:flex;align-items:center;gap:6px;font-size:0.82rem;padding:6px 14px">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                Novo Colaborador
              </button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 110px 100px;padding:8px 20px;border-bottom:1px solid #f0f0f0;background:#f8fafc">
              <span style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:#a0aec0">Colaborador</span>
              <span style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:#a0aec0">Perfil</span>
              <span style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:#a0aec0">Ações</span>
            </div>
            ${cols.map(c => `
              <div style="display:grid;grid-template-columns:1fr 110px 100px;align-items:center;padding:12px 20px;border-bottom:1px solid #f7f7f7;${!c.ativo ? 'opacity:.5' : ''}">
                <div style="display:flex;align-items:center;gap:12px">
                  <div style="width:42px;height:42px;border-radius:50%;background:${this.avatarColor(c.nome)};display:flex;align-items:center;justify-content:center;color:white;font-weight:700;font-size:1rem;overflow:hidden;flex-shrink:0">
                    ${c.foto ? `<img src="${c.foto}" style="width:100%;height:100%;object-fit:cover">` : c.nome.charAt(0).toUpperCase()}
                  </div>
                  <div>
                    <div style="font-weight:600;font-size:0.9rem">${c.nome}</div>
                    <div style="font-size:0.75rem;color:#718096">${c.funcao || 'Sem função'}</div>
                    <div style="font-size:0.72rem;color:#94a3b8">${c.email || ''}</div>
                  </div>
                </div>
                <div>
                  <div style="display:flex;flex-direction:column;gap:4px">
                    ${(c.admin_conta ?? c.admin)
                      ? '<span style="display:inline-flex;align-items:center;gap:4px;background:#fef3c7;color:#d97706;padding:3px 10px;border-radius:20px;font-size:0.73rem;font-weight:600"><svg width="10" height="10" viewBox="0 0 24 24" fill="#d97706" stroke="none"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg> Admin</span>'
                      : '<span style="display:inline-flex;align-items:center;gap:4px;background:#f0f0f0;color:#718096;padding:3px 10px;border-radius:20px;font-size:0.73rem"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#718096" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> Colaborador</span>'}
                    ${!(c.admin_conta ?? c.admin) && c.encarregado ? '<span style="display:inline-flex;align-items:center;gap:4px;background:#ede9fe;color:#6d28d9;padding:3px 10px;border-radius:20px;font-size:0.73rem;font-weight:600">Encarregado</span>' : ''}
                    ${this._setoresDe(c).map(setor => `<span style="display:inline-flex;align-items:center;gap:3px;background:#ebf8ff;color:#2b6cb0;padding:2px 8px;border-radius:20px;font-size:0.68rem;font-weight:600"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg> ${_txt(setor)}</span>`).join('')}
                  </div>
                </div>
                <div style="display:flex;gap:5px">
                  <button class="btn btn-sm btn-empresas-col" title="Gerenciar empresas"
                    data-id="${c.id}" data-nome="${c.nome}"
                    style="padding:5px 8px;background:#ebf8ff;border-color:#bee3f8;color:#2b6cb0">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
                  </button>
                  <button class="btn btn-sm btn-editar-col" title="Editar"
                    data-id="${c.id}" data-nome="${c.nome}" data-funcao="${c.funcao||''}" data-admin="${c.admin_conta ?? c.admin ?? 0}" data-foto="${c.foto||''}" data-email="${c.email||''}" data-setor="${c.setor||''}"
                    style="padding:5px 8px;background:#fefcbf;border-color:#f6e05e;color:#744210">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                  </button>
                  <button class="btn btn-sm btn-excluir-col" title="${c.ativo ? 'Desativar' : 'Ativar'}"
                    data-id="${c.id}" data-ativo="${c.ativo}"
                    style="padding:5px 8px;background:#fff5f5;border-color:#fed7d7;color:#c53030">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
                  </button>
                </div>
              </div>`).join('')}
          </div>

          <!-- Vincular empresa a todos — sempre visível -->
          <div class="card">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#718096" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              <span style="font-weight:700;text-transform:uppercase;font-size:0.78rem;color:#718096;letter-spacing:.05em">Vincular Empresa a Todos</span>
            </div>
            <p style="font-size:0.8rem;color:#718096;margin-bottom:12px">Adiciona uma empresa para todos os colaboradores ativos de uma vez.</p>
            <div style="position:relative;display:flex;align-items:center">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:10px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input type="text" id="vincular-search" placeholder="Buscar empresa..." autocomplete="off"
                style="width:100%;padding:9px 12px 9px 32px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem">
              <div id="vincular-results" class="search-results" style="position:absolute;top:100%;left:0;right:0;z-index:100"></div>
            </div>
          </div>
        </div>

        <!-- Painel formulário (oculto por padrão, abre ao clicar Novo/Editar) -->
        <div id="col-form-panel" style="display:none;position:fixed;top:0;right:0;bottom:0;width:380px;background:#fff;box-shadow:-4px 0 24px rgba(0,0,0,0.12);z-index:500;overflow-y:auto;padding:24px">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px">
            <div style="display:flex;align-items:center;gap:8px">
              <span id="form-col-icone">➕</span>
              <span id="form-col-titulo" style="font-weight:700;font-size:0.92rem;color:#2d3748">Novo Colaborador</span>
            </div>
            <button id="btn-fechar-form-col" style="background:none;border:none;font-size:1.4rem;color:#a0aec0;cursor:pointer;line-height:1">×</button>
          </div>
          <input type="hidden" id="col-id">

          <div style="margin-bottom:12px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Nome completo *</label>
            <input id="col-nome" type="text" placeholder="Ex: João da Silva"
              style="width:100%;padding:9px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
          </div>

          <div style="margin-bottom:12px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">Função / Cargo</label>
            <input id="col-funcao" type="text" placeholder="Ex: Assistente Financeiro"
              style="width:100%;padding:9px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
          </div>

          <div style="margin-bottom:12px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">E-mail <span style="color:#e53e3e">*</span></label>
            <input id="col-email" type="email" placeholder="colaborador@empresa.com.br" autocomplete="off"
              style="width:100%;padding:9px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
          </div>

          <div style="margin-bottom:14px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">
              <span id="col-senha-label">Senha</span>
              <span style="color:#718096;font-weight:400" id="col-senha-dica"> (mínimo 6 caracteres)</span>
            </label>
            <input id="col-senha" type="password" placeholder="••••••••" autocomplete="new-password"
              style="width:100%;padding:9px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
          </div>

          <div style="margin-bottom:14px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:4px">
              Setores <span style="color:#718096;font-weight:400">(opcional — pode marcar mais de um)</span>
            </label>
            <div id="col-setores-box">${this._checksSetoresHtml('col-setor-chk')}</div>
            <div style="font-size:0.72rem;color:#a0aec0;margin-top:4px">Sem setor marcado, a pessoa vê as atividades de todos os setores.</div>
          </div>

          <div style="margin-bottom:12px;display:flex;align-items:center;gap:10px">
            <label class="toggle-ativo" style="margin:0">
              <input id="col-admin" type="checkbox">
              <span class="toggle-slider"></span>
            </label>
            <span style="font-size:0.85rem;color:#4a5568">Administrador
              <span style="color:#718096;font-size:0.76rem">(acesso total)</span></span>
          </div>

          <div id="col-encarregado-linha" style="margin-bottom:12px;display:flex;align-items:center;gap:10px">
            <label class="toggle-ativo" style="margin:0">
              <input id="col-encarregado" type="checkbox">
              <span class="toggle-slider"></span>
            </label>
            <span style="font-size:0.85rem;color:#4a5568">Encarregado
              <span style="color:#718096;font-size:0.76rem">(acompanha a equipe dos setores dele)</span></span>
          </div>

          <div id="col-acompanha-box" style="display:none;margin:0 0 14px;padding:10px 12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px">
            <div style="font-size:0.78rem;font-weight:600;color:#4a5568;margin-bottom:6px">Também pode acompanhar</div>
            <div id="col-acompanha-lista"></div>
          </div>

          <div style="margin-bottom:20px">
            <label style="font-size:0.8rem;font-weight:600;color:#4a5568;display:block;margin-bottom:6px">
              Foto <span style="color:#718096;font-weight:400">(opcional — PNG ou JPG)</span>
            </label>
            <div style="display:flex;align-items:center;gap:12px">
              <div id="col-foto-preview"
                style="width:50px;height:50px;border-radius:50%;background:#e2e8f0;display:flex;align-items:center;justify-content:center;font-size:1.3rem;overflow:hidden;flex-shrink:0;color:#718096">?</div>
              <div>
                <div style="display:flex;gap:6px;margin-bottom:4px">
                  <button class="btn btn-sm" id="btn-foto-sel" style="background:#f7fafc">🖼 Selecionar</button>
                  <button class="btn btn-sm" id="btn-foto-remover" style="background:#fff5f5;border-color:#fed7d7;color:#c53030;display:none">✕ Remover</button>
                </div>
                <div id="col-foto-nome" style="font-size:0.72rem;color:#718096">Quadrada recomendada</div>
              </div>
              <input type="file" id="col-foto-input" accept="image/png,image/jpeg" style="display:none">
            </div>
          </div>

          <div style="display:flex;gap:8px">
            <button class="btn btn-primary" id="btn-salvar-col" style="flex:1">💾 Salvar</button>
            <button class="btn" id="btn-limpar-col">Cancelar</button>
          </div>
        </div>

        <!-- Modal empresas do colaborador -->
        <div id="modal-empresas-col" class="modal">
          <div class="modal-content" style="max-width:480px">
            <div class="modal-header">
              <h2>🏢 Empresas — <span id="modal-col-nome" style="color:#3498db"></span></h2>
              <button class="modal-close" id="btn-fechar-modal-emp">×</button>
            </div>
            <div class="modal-body">
              <div style="position:relative;margin-bottom:16px">
                <input type="text" id="empresa-col-search" placeholder="🔍 Buscar empresa para adicionar..."
                  style="width:100%;padding:9px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem" autocomplete="off">
                <div id="empresa-col-results" class="search-results" style="position:absolute;top:100%;left:0;right:0;z-index:200"></div>
              </div>
              <div id="empresa-col-lista" style="max-height:300px;overflow-y:auto"></div>
            </div>
          </div>
        </div>`;
    } catch { return `<div class="loading">Erro ao carregar colaboradores</div>`; }
  }

  configurarEventosColaboradores() {
    this._colAtualId = null;

    const abrirPanel = () => { document.getElementById('col-form-panel').style.display = 'block'; };

    // Encarregado só faz sentido para quem não é administrador; "acompanhar" lista os setores que não são dele
    const atualizarPerfil = (acompanha = null) => {
      const admin = document.getElementById('col-admin').checked;
      const enc = document.getElementById('col-encarregado');
      document.getElementById('col-encarregado-linha').style.display = admin ? 'none' : 'flex';
      const mostrar = !admin && enc.checked;
      document.getElementById('col-acompanha-box').style.display = mostrar ? 'block' : 'none';
      const marcados = acompanha ?? this._setoresMarcados('col-acompanha-chk');
      document.getElementById('col-acompanha-lista').innerHTML =
        this._checksSetoresHtml('col-acompanha-chk', marcados, this._setoresMarcados('col-setor-chk'));
    };
    const marcarSetores = (classe, lista) => {
      const m = new Set((lista || []).map(s => s.toLowerCase()));
      document.querySelectorAll('.' + classe).forEach(c => { c.checked = m.has(c.value.toLowerCase()); });
    };
    document.getElementById('col-admin')?.addEventListener('change', () => atualizarPerfil());
    document.getElementById('col-encarregado')?.addEventListener('change', () => atualizarPerfil());
    document.getElementById('col-setores-box')?.addEventListener('change', () => atualizarPerfil());
    const fecharPanel = () => { document.getElementById('col-form-panel').style.display = 'none'; };

    const limparForm = () => {
      document.getElementById('col-id').value = '';
      document.getElementById('col-nome').value = '';
      document.getElementById('col-funcao').value = '';
      document.getElementById('col-email').value = '';
      document.getElementById('col-senha').value = '';
      document.getElementById('col-senha-label').textContent = 'Senha';
      document.getElementById('col-senha-dica').textContent = ' (mínimo 6 caracteres)';
      document.getElementById('col-admin').checked = false;
      document.getElementById('col-foto-preview').innerHTML = '?';
      document.getElementById('col-foto-preview').style.background = '#e2e8f0';
      document.getElementById('col-foto-nome').textContent = 'Quadrada recomendada';
      document.getElementById('btn-foto-remover').style.display = 'none';
      marcarSetores('col-setor-chk', []);
      document.getElementById('col-encarregado').checked = false;
      atualizarPerfil([]);
      document.getElementById('form-col-titulo').textContent = 'Novo Colaborador';
      document.getElementById('form-col-icone').textContent = '+';
      this._colsFotoBase64 = '';
      this._removerFoto = false;
    };

    document.getElementById('btn-novo-col')?.addEventListener('click', () => { limparForm(); abrirPanel(); document.getElementById('col-nome').focus(); });
    document.getElementById('btn-limpar-col')?.addEventListener('click', () => { limparForm(); fecharPanel(); });
    document.getElementById('btn-fechar-form-col')?.addEventListener('click', fecharPanel);

    // Upload de foto
    document.getElementById('btn-foto-sel')?.addEventListener('click', () =>
      document.getElementById('col-foto-input').click());
    document.getElementById('col-foto-input')?.addEventListener('change', e => {
      const file = e.target.files[0];
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) { alert('Foto muito grande (máx 10MB)'); return; }
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const MAX = 256;
          const scale = Math.min(MAX / img.width, MAX / img.height, 1);
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
          const base64 = canvas.toDataURL('image/jpeg', 0.85);
          this._colsFotoBase64 = base64;
          this._removerFoto = false;
          document.getElementById('col-foto-preview').innerHTML = `<img src="${base64}" style="width:100%;height:100%;object-fit:cover">`;
          document.getElementById('col-foto-nome').textContent = file.name;
          document.getElementById('btn-foto-remover').style.display = 'inline-flex';
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });

    document.getElementById('btn-foto-remover')?.addEventListener('click', () => {
      this._colsFotoBase64 = '';
      this._removerFoto = true;
      document.getElementById('col-foto-preview').innerHTML = '?';
      document.getElementById('col-foto-preview').style.background = '#e2e8f0';
      document.getElementById('col-foto-nome').textContent = 'Sem foto';
      document.getElementById('btn-foto-remover').style.display = 'none';
      document.getElementById('col-foto-input').value = '';
    });

    // Salvar
    document.getElementById('btn-salvar-col')?.addEventListener('click', async () => {
      const id = document.getElementById('col-id').value;
      const nome = document.getElementById('col-nome').value.trim();
      const funcao = document.getElementById('col-funcao').value.trim();
      const email = document.getElementById('col-email').value.trim();
      const senha = document.getElementById('col-senha').value;
      const admin = document.getElementById('col-admin').checked;
      const setores = this._setoresMarcados('col-setor-chk');
      const encarregado = !admin && document.getElementById('col-encarregado').checked;
      const acompanha = encarregado ? this._setoresMarcados('col-acompanha-chk').filter(s => !setores.includes(s)) : [];
      if (!nome) { alert('Nome é obrigatório'); return; }
      if (!id && !email) { alert('E-mail é obrigatório para novo colaborador'); return; }
      if (!id && !senha) { alert('Senha é obrigatória para novo colaborador'); return; }
      if (!id && senha.length < 6) { alert('Senha deve ter no mínimo 6 caracteres'); return; }
      if (id && senha && senha.length < 6) { alert('Nova senha deve ter no mínimo 6 caracteres'); return; }
      try {
        const foto = this._removerFoto ? null : (this._colsFotoBase64 || undefined);
        const payload = {
          nome, funcao,
          admin_conta: admin ? 1 : 0,
          setores, encarregado: encarregado ? 1 : 0, setores_acompanha: acompanha,
          ...(email ? { email } : {}),
          ...(senha ? { senha } : {}),
          ...(foto !== undefined ? { foto } : {}),
        };
        if (id) {
          await this.api(`/api/colaboradores/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
          // Se editou o próprio perfil, atualiza avatar da sidebar imediatamente
          if (parseInt(id) === this.colaborador?.id) {
            const fotoAtual = foto !== undefined ? foto : this._colsFotoAtual;
            this._atualizarAvatarSidebar(nome, fotoAtual || '');
            document.getElementById('current-user').textContent = nome;
            this.usuario = nome;
          }
        } else {
          await this.api('/api/colaboradores', { method: 'POST', body: JSON.stringify(payload) });
        }
        fecharPanel();
        await this.carregarColaboradores();
        await this.mudarTab('colaboradores');
      } catch (e) { alert('Erro ao salvar: ' + e.message); }
    });

    // Editar
    document.querySelectorAll('.btn-editar-col').forEach(btn => {
      btn.addEventListener('click', () => {
        document.getElementById('col-id').value = btn.dataset.id;
        document.getElementById('col-nome').value = btn.dataset.nome;
        document.getElementById('col-funcao').value = btn.dataset.funcao;
        document.getElementById('col-admin').checked = btn.dataset.admin === '1' || btn.dataset.admin === 'true';
        document.getElementById('form-col-titulo').textContent = 'Editar Colaborador';
        document.getElementById('form-col-icone').textContent = '✏️';
        this._colsFotoBase64 = '';
        this._colsFotoAtual = btn.dataset.foto || '';
        this._removerFoto = false;
        const preview = document.getElementById('col-foto-preview');
        if (btn.dataset.foto) {
          preview.innerHTML = `<img src="${btn.dataset.foto}" style="width:100%;height:100%;object-fit:cover">`;
          document.getElementById('btn-foto-remover').style.display = 'inline-flex';
          document.getElementById('col-foto-nome').textContent = 'Foto atual';
        } else {
          preview.innerHTML = btn.dataset.nome.charAt(0).toUpperCase();
          document.getElementById('btn-foto-remover').style.display = 'none';
          document.getElementById('col-foto-nome').textContent = 'Sem foto';
        }
        preview.style.background = this.avatarColor(btn.dataset.nome);
        document.getElementById('col-email').value = btn.dataset.email || '';
        document.getElementById('col-senha').value = '';
        const colEdit = this._colsPorId?.[btn.dataset.id] || {};
        marcarSetores('col-setor-chk', this._setoresDe(colEdit));
        document.getElementById('col-encarregado').checked = !!colEdit.encarregado;
        atualizarPerfil(colEdit.setores_acompanha || []);
        document.getElementById('col-senha-label').textContent = 'Nova Senha';
        document.getElementById('col-senha-dica').textContent = ' (deixe em branco para não alterar)';
        abrirPanel();
        document.getElementById('col-nome').focus();
      });
    });

    // Excluir/Ativar
    document.querySelectorAll('.btn-excluir-col').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ativo = btn.dataset.ativo === '1' || btn.dataset.ativo === 'true';
        const acao = ativo ? 'Desativar' : 'Ativar';
        if (!confirm(`${acao} este colaborador?`)) return;
        try {
          await this.api(`/api/colaboradores/${btn.dataset.id}`, { method: 'PUT', body: JSON.stringify({ ativo: !ativo }) });
          await this.carregarColaboradores();
          await this.mudarTab('colaboradores');
        } catch (e) { alert('Erro: ' + e.message); }
      });
    });

    // Vincular empresa a todos
    let tVincular;
    document.getElementById('vincular-search')?.addEventListener('input', e => {
      clearTimeout(tVincular);
      const q = e.target.value.trim();
      if (q.length < 2) { document.getElementById('vincular-results').classList.remove('show'); return; }
      tVincular = setTimeout(() => this.buscarVincularTodos(q), 300);
    });

    // Gerenciar empresas do colaborador (modal)
    document.querySelectorAll('.btn-empresas-col').forEach(btn => {
      btn.addEventListener('click', () => this.abrirModalEmpresas(btn.dataset.id, btn.dataset.nome));
    });

    document.getElementById('btn-fechar-modal-emp')?.addEventListener('click', () =>
      document.getElementById('modal-empresas-col').classList.remove('show'));
  }

  async buscarVincularTodos(q) {
    try {
      const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
      const results = document.getElementById('vincular-results');
      results.innerHTML = lista.map(e => `
        <div class="search-result-item" data-id="${e.id}">
          <div class="result-nome">${e.nome}</div>
          <div class="result-info">${e.codigo_interno || ''}</div>
        </div>`).join('') || '<div class="search-result-item">Nenhuma encontrada</div>';
      results.querySelectorAll('.search-result-item[data-id]').forEach(item => {
        item.addEventListener('click', async () => {
          results.classList.remove('show');
          document.getElementById('vincular-search').value = '';
          if (!confirm(`Vincular "${item.querySelector('.result-nome').textContent}" para TODOS os colaboradores?`)) return;
          try {
            const cols = await this.api('/api/colaboradores');
            const ativos = cols.filter(c => c.ativo);
            await Promise.all(ativos.map(c =>
              this.api(`/api/colaboradores/${c.id}/empresas`, {
                method: 'POST', body: JSON.stringify({ empresa_id: parseInt(item.dataset.id) })
              }).catch(() => {})
            ));
            alert(`Empresa vinculada a ${ativos.length} colaborador(es)!`);
          } catch (e) { alert('Erro: ' + e.message); }
        });
      });
      results.classList.add('show');
    } catch (e) { console.error(e); }
  }

  async abrirModalEmpresas(colId, colNome) {
    this._colAtualId = colId;
    document.getElementById('modal-col-nome').textContent = colNome;
    document.getElementById('modal-empresas-col').classList.add('show');
    await this.carregarEmpresasColaborador(colId);

    let tEmp;
    const searchInput = document.getElementById('empresa-col-search');
    searchInput.value = '';
    searchInput.oninput = e => {
      clearTimeout(tEmp);
      const q = e.target.value.trim();
      if (q.length < 2) { document.getElementById('empresa-col-results').classList.remove('show'); return; }
      tEmp = setTimeout(() => this.buscarEmpresaParaCol(q, colId), 300);
    };
  }

  async carregarEmpresasColaborador(colId) {
    try {
      const empresas = await this.api(`/api/colaboradores/${colId}/empresas`);
      const lista = document.getElementById('empresa-col-lista');
      if (!empresas.length) {
        lista.innerHTML = '<div style="color:#718096;text-align:center;padding:20px;font-size:0.85rem">Nenhuma empresa vinculada</div>';
        return;
      }
      lista.innerHTML = empresas.map(e => `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid #f0f0f0">
          <div>
            <div style="font-size:0.88rem;font-weight:600">${e.nome}</div>
            <div style="font-size:0.75rem;color:#718096">${e.codigo_interno || e.cnpj || ''}</div>
          </div>
          <button class="btn btn-sm btn-remover-emp" data-colid="${colId}" data-empid="${e.id}"
            style="background:#fff5f5;border-color:#fed7d7;color:#c53030;font-size:0.75rem">Remover</button>
        </div>`).join('');
      lista.querySelectorAll('.btn-remover-emp').forEach(btn => {
        btn.addEventListener('click', async () => {
          try {
            await this.api(`/api/colaboradores/${btn.dataset.colid}/empresas/${btn.dataset.empid}`, { method: 'DELETE' });
            await this.carregarEmpresasColaborador(colId);
          } catch (e) { alert('Erro: ' + e.message); }
        });
      });
    } catch (e) { console.error(e); }
  }

  async buscarEmpresaParaCol(q, colId) {
    try {
      const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
      const results = document.getElementById('empresa-col-results');
      results.innerHTML = lista.map(e => `
        <div class="search-result-item" data-id="${e.id}">
          <div class="result-nome">${e.nome}</div>
          <div class="result-info">${e.codigo_interno || ''}</div>
        </div>`).join('') || '<div class="search-result-item">Nenhuma encontrada</div>';
      results.querySelectorAll('.search-result-item[data-id]').forEach(item => {
        item.addEventListener('click', async () => {
          results.classList.remove('show');
          document.getElementById('empresa-col-search').value = '';
          try {
            await this.api(`/api/colaboradores/${colId}/empresas`, {
              method: 'POST', body: JSON.stringify({ empresa_id: parseInt(item.dataset.id) })
            });
            await this.carregarEmpresasColaborador(colId);
          } catch (e) { alert('Erro: ' + e.message); }
        });
      });
      results.classList.add('show');
    } catch (e) { console.error(e); }
  }

  // ── Configurar ────────────────────────────────────────────────────────────
  renderConfigurar() {
    const empresa = this.empresaConfigurar || this.empresaSelecionada;
    return `
      <div style="display:flex;flex-direction:column;gap:14px">
        <div class="card cfg-busca-card">
          <div class="cfg-section-label" style="display:flex;align-items:center;gap:6px">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
            SELECIONAR EMPRESA
          </div>
          <div style="position:relative;display:flex;align-items:center">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:12px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input autocomplete="off" type="text" id="cfg-search" class="cfg-search-input"
              placeholder="Buscar empresa pelo nome..."
              value="${empresa ? empresa.nome : ''}" style="padding-left:36px">
            <div id="cfg-search-results" class="search-results"></div>
          </div>
        </div>
        <div id="cfg-conteudo">
          ${empresa
            ? '<div class="loading"></div>'
            : `<div class="empty-state"><div class="empty-state-icon"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#cbd5e0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></div><div class="empty-state-text">Busque e selecione uma empresa acima</div></div>`}
        </div>
      </div>`;
  }

  configurarEventosConfigurar() {
    const input = document.getElementById('cfg-search');
    let t;
    input.addEventListener('input', () => {
      clearTimeout(t);
      const q = input.value.trim();
      if (q.length < 2) { document.getElementById('cfg-search-results').classList.remove('show'); return; }
      t = setTimeout(() => this.buscarEmpresaConfigurar(q), 300);
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#cfg-search') && !e.target.closest('#cfg-search-results'))
        document.getElementById('cfg-search-results')?.classList.remove('show');
    });
    const empresa = this.empresaConfigurar || this.empresaSelecionada;
    if (empresa) this.carregarConfigurarEmpresa(empresa.id);
  }

  async buscarEmpresaConfigurar(q) {
    try {
      const lista = await this.api(`/api/empresas?search=${encodeURIComponent(q)}`);
      const results = document.getElementById('cfg-search-results');
      if (!lista.length) {
        results.innerHTML = '<div class="search-result-item" style="color:#a0aec0">Nenhuma empresa encontrada</div>';
      } else {
        results.innerHTML = lista.map(e => `
          <div class="search-result-item" data-id="${e.id}">
            <div class="result-nome">${e.nome}</div>
            <div class="result-info">${e.codigo_interno || ''}</div>
          </div>`).join('');
        results.querySelectorAll('.search-result-item[data-id]').forEach(item => {
          item.addEventListener('click', async () => {
            const emp = lista.find(e => String(e.id) === item.dataset.id);
            this.empresaConfigurar = emp;
            document.getElementById('cfg-search').value = emp.nome;
            results.classList.remove('show');
            await this.carregarConfigurarEmpresa(emp.id);
          });
        });
      }
      results.classList.add('show');
    } catch (e) { console.error(e); }
  }

  async carregarConfigurarEmpresa(empresaId) {
    const container = document.getElementById('cfg-conteudo');
    container.innerHTML = '<div class="loading"></div>';
    try {
      const atividades = await this.api(`/api/empresas/${empresaId}/atividades?todas=1`);
      const nomeEmpresa = this.empresaConfigurar?.nome || this.empresaSelecionada?.nome || '';
      const grupos = {};
      atividades.forEach(a => { const g = a.grupo || 'Geral'; (grupos[g] = grupos[g] || []).push(a); });

      const total    = atividades.length;
      const habCount = atividades.filter(a => a.habilitada).length;

      container.innerHTML = `
        <div class="card cfg-lista-card">
          <div class="cfg-empresa-header">
            <div>
              <div class="cfg-empresa-nome">⚙️ ${nomeEmpresa.toUpperCase()}</div>
              <div class="cfg-count" id="cfg-count-label">${habCount} de ${total} atividades habilitadas</div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn cfg-btn-habilitar" id="btn-habilitar-todas">Habilitar Todas</button>
              <button class="btn cfg-btn-desabilitar" id="btn-desabilitar-todas">Desabilitar Todas</button>
            </div>
          </div>

          <div class="cfg-grupos">
            ${Object.entries(grupos).map(([grupo, atvsGrupo]) => {
              const todoHab = atvsGrupo.every(a => a.habilitada);
              return `
              <div class="cfg-grupo-section" data-grupo="${grupo}">
                <div class="cfg-grupo-header" style="display:flex;align-items:center;justify-content:space-between">
                  <span>${grupo.toUpperCase()}</span>
                  <label class="toggle-ativo" title="${todoHab ? 'Desabilitar grupo' : 'Habilitar grupo'}">
                    <input type="checkbox" class="cfg-grupo-toggle" ${todoHab ? 'checked' : ''}
                      data-empresa="${empresaId}" data-grupo="${grupo}">
                    <span class="toggle-slider"></span>
                  </label>
                </div>
                ${atvsGrupo.map(a => `
                  <div class="cfg-atv-row">
                    <span class="cfg-atv-nome">${a.nome}</span>
                    <label class="toggle-ativo">
                      <input type="checkbox" class="cfg-toggle" ${a.habilitada ? 'checked' : ''}
                        data-empresa="${empresaId}" data-atv="${a.atividade_id}">
                      <span class="toggle-slider"></span>
                    </label>
                  </div>`).join('')}
              </div>`;
            }).join('')}
          </div>
        </div>`;

      const atualizarContagem = () => {
        const todos    = container.querySelectorAll('.cfg-toggle');
        const habN     = [...todos].filter(t => t.checked).length;
        const label    = document.getElementById('cfg-count-label');
        if (label) label.textContent = `${habN} de ${todos.length} atividades habilitadas`;
      };

      const salvarToggle = async (toggle) => {
        try {
          await this.api(`/api/empresas/${toggle.dataset.empresa}/atividades/${toggle.dataset.atv}`, {
            method: 'PUT', body: JSON.stringify({ habilitada: toggle.checked })
          });
          atualizarContagem();
        } catch { toggle.checked = !toggle.checked; }
      };

      container.querySelectorAll('.cfg-toggle').forEach(toggle => {
        toggle.addEventListener('change', () => {
          salvarToggle(toggle);
          // Sincroniza o toggle do grupo
          const section = toggle.closest('.cfg-grupo-section');
          if (section) {
            const grupoToggle = section.querySelector('.cfg-grupo-toggle');
            const todos = [...section.querySelectorAll('.cfg-toggle')];
            if (grupoToggle) grupoToggle.checked = todos.every(t => t.checked);
          }
        });
      });

      container.querySelectorAll('.cfg-grupo-toggle').forEach(gToggle => {
        gToggle.addEventListener('change', async () => {
          const section = gToggle.closest('.cfg-grupo-section');
          if (!section) return;
          const toggles = [...section.querySelectorAll('.cfg-toggle')];
          const habilitar = gToggle.checked;
          const toChange = toggles.filter(t => t.checked !== habilitar);
          toChange.forEach(t => { t.checked = habilitar; });
          await Promise.all(toChange.map(t =>
            this.api(`/api/empresas/${t.dataset.empresa}/atividades/${t.dataset.atv}`, {
              method: 'PUT', body: JSON.stringify({ habilitada: habilitar })
            }).catch(() => { t.checked = !habilitar; })
          ));
          atualizarContagem();
        });
      });

      document.getElementById('btn-habilitar-todas')?.addEventListener('click', async () => {
        const toggles = [...container.querySelectorAll('.cfg-toggle:not(:checked)')];
        toggles.forEach(t => { t.checked = true; });
        await Promise.all(toggles.map(t =>
          this.api(`/api/empresas/${t.dataset.empresa}/atividades/${t.dataset.atv}`, {
            method: 'PUT', body: JSON.stringify({ habilitada: true })
          }).catch(() => { t.checked = false; })
        ));
        atualizarContagem();
      });

      document.getElementById('btn-desabilitar-todas')?.addEventListener('click', async () => {
        const toggles = [...container.querySelectorAll('.cfg-toggle:checked')];
        toggles.forEach(t => { t.checked = false; });
        await Promise.all(toggles.map(t =>
          this.api(`/api/empresas/${t.dataset.empresa}/atividades/${t.dataset.atv}`, {
            method: 'PUT', body: JSON.stringify({ habilitada: false })
          }).catch(() => { t.checked = true; })
        ));
        atualizarContagem();
      });

    } catch (e) { container.innerHTML = `<div class="empty-state"><div class="empty-state-icon">⚠️</div><div class="empty-state-text">Erro ao carregar</div></div>`; }
  }

  // ── Status Geral ──────────────────────────────────────────────────────────
  // ── Status Tab ────────────────────────────────────────────────────────────

  _renderStatusShell() {
    const userName = this.usuario || '—';
    if (this._statusView === 'anual') this._statusView = 'empresas';
    const icoUsers    = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`;
    const icoBuilding = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>`;
    const icoRefresh  = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>`;
    const icoChart    = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3498db" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>`;
    const icoSearch   = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="status-search-icon"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
    return `
      <div class="status-page">
        <div class="card status-header-card">
          <div>
            <div class="status-title">${icoChart} Status de Atividades</div>
            <div class="status-subtitle">${userName} · Período: <span style="color:#3498db;font-weight:700">${this.periodo || '—'}</span></div>
          </div>
          <div class="status-controls">
            <div class="status-search-wrap">
              ${icoSearch}
              <input autocomplete="off" id="status-search" class="status-search" placeholder="Buscar empresa..." value="${this._statusSearch || ''}">
            </div>
            <div class="status-view-toggle">
              <button class="btn-status-view${this._statusView === 'colaboradores' ? ' active' : ''}" data-view="colaboradores">${icoUsers} Colaboradores</button>
              <button class="btn-status-view${this._statusView !== 'colaboradores' ? ' active' : ''}" data-view="empresas">${icoBuilding} Empresas</button>
            </div>
            <button class="btn btn-secondary btn-sm" id="btn-status-refresh" style="display:flex;align-items:center;gap:5px">${icoRefresh} Atualizar</button>
          </div>
        </div>
        <div id="status-summary-area"></div>
        <div id="status-main-content"><div class="loading"></div></div>
      </div>`;
  }

  async _carregarStatus(silencioso = false) {
    const el = document.getElementById('status-main-content');
    if (el && !silencioso) el.innerHTML = '<div class="loading"></div>';
    try {
      const anoStatus = (this.periodo || '').split('/')[1] || new Date().getFullYear();
      [this._statusData, this._statusAnoResumo] = await Promise.all([
        this.api(`/api/status/geral?periodo=${encodeURIComponent(this.periodo)}`),
        this.api(`/api/status/anual?ano=${anoStatus}`).catch(() => null)
      ]);
      // Quem está aberto passa a usar os dados recém-carregados, e não os do mês anterior
      const { geral, colaboradores } = this._statusData;
      if (this._statusEmpresaDetalhe) this._statusEmpresaDetalhe = geral.find(e => e.empresa.id === this._statusEmpresaDetalhe.empresa.id) || null;
      if (this._statusColabDetalhe) this._statusColabDetalhe = colaboradores.find(c => c.colaborador.id === this._statusColabDetalhe.colaborador.id) || null;
      this._renderStatusContent();
    } catch (e) {
      if (el) el.innerHTML = `<div class="empty-state"><div class="empty-state-icon">⚠️</div><div class="empty-state-text">Erro ao carregar: ${e.message}</div></div>`;
    }
  }

  _renderStatusContent() {
    if (this._statusEmpresaDetalhe) {
      this._renderEmpresaDetalhe(this._statusEmpresaDetalhe);
      return;
    }
    if (this._statusColabDetalhe) {
      this._renderCollabDetalhe(this._statusColabDetalhe);
      return;
    }
    this._renderStatusSummary();
    if (this._statusView === 'colaboradores') {
      this._renderStatusColaboradores();
    } else {
      this._renderStatusEmpresas();
    }
  }

  _statusColor(pct) {
    if (pct >= 100) return '#27ae60';
    if (pct >= 70)  return '#e67e22';
    if (pct >= 40)  return '#e67e22';
    return '#e74c3c';
  }

  _irParaPeriodo(p) {
    if (!p || p === this.periodo) return;
    this.periodo = p;
    localStorage.setItem('gridflow_periodo', p);
    const d = document.getElementById('periodo-display');
    if (d) d.textContent = p;
    this.atualizarConteudo();
  }

  // Topo do Status Geral: anel do mês, régua do ano, números, alerta e setores (que filtram as empresas)
  _renderStatusSummary() {
    const summaryEl = document.getElementById('status-summary-area');
    if (!summaryEl || !this._statusData) return;
    const { colaboradores, geral } = this._statusData;
    const nomeMes = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    const viewEmp = this._statusView !== 'colaboradores';

    const soma = {};
    geral.forEach(e => Object.entries(e.por_setor || {}).forEach(([s, v]) => {
      const t = soma[s] ||= { total: 0, concluidas: 0 };
      t.total += v.total; t.concluidas += v.concluidas;
    }));
    const setores = Object.keys(soma).sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || a.localeCompare(b));
    if (this._statusSetor != null && !(this._statusSetor in soma)) this._statusSetor = null;
    const sel = viewEmp ? (this._statusSetor ?? null) : null;
    const nomeSetor = s => s || 'Sem setor';
    const valorDe = e => sel === null ? e : (e.por_setor?.[sel] || { total: 0, concluidas: 0 });

    const totalAtv  = geral.reduce((t, e) => t + valorDe(e).total, 0);
    const totalConc = geral.reduce((t, e) => t + valorDe(e).concluidas, 0);
    const pctGeral  = totalAtv ? Math.round(totalConc / totalAtv * 100) : 0;
    const cor = this._statusColor(pctGeral);
    const empsComAtv = geral.filter(e => valorDe(e).total > 0);
    const completas  = empsComAtv.filter(e => valorDe(e).concluidas === valorDe(e).total).length;

    // Régua: % de cada mês do ano, somando as empresas (e o setor escolhido)
    const mesSel = parseInt((this.periodo || '').split('/')[0]) || 12;
    const anual = this._statusAnoResumo;
    const regua = anual?.meses ? `
      <div class="ste-regua stg-regua" title="% feito em cada mês — clique para ir ao mês">
        ${anual.meses.map((per, k) => {
          let t = 0, c = 0;
          anual.empresas.forEach(e => {
            const m = e.meses[per]; if (!m) return;
            const v = sel === null ? m : (m.por_setor?.[sel] || { total: 0, concluidas: 0 });
            t += v.total; c += v.concluidas;
          });
          const p = t ? Math.round(c / t * 100) : 0, futuro = k + 1 > mesSel;
          return `<button type="button" class="ste-mes${per === this.periodo ? ' atual' : ''}${futuro ? ' futuro' : ''}" data-ir-periodo="${per}" title="${nomeMes[k]}: ${futuro ? 'a vencer' : p + '% feito'}">
            <span class="ste-barra"><i style="height:${futuro ? 0 : Math.max(p, 4)}%;background:${futuro ? 'transparent' : this._statusColor(p)}"></i></span>
            <span class="ste-mes-nome">${nomeMes[k].slice(0, 1)}</span>
          </button>`;
        }).join('')}
      </div>` : '';

    const R = 40, CIRC = 2 * Math.PI * R;
    const numeros = viewEmp
      ? [[empsComAtv.length, 'empresas'], [completas, '100% concluídas'], [totalAtv - totalConc, 'atividades faltam']]
      : [[colaboradores.length, 'colaboradores'], [geral.length, 'empresas'], [totalAtv - totalConc, 'atividades faltam']];

    // Alerta: setor mais atrasado e as empresas mais atrasadas
    const pctDe = v => v.total ? Math.round(v.concluidas / v.total * 100) : 100;
    const piorSetor = sel === null && setores.length > 1
      ? setores.filter(s => soma[s].total).sort((a, b) => pctDe(soma[a]) - pctDe(soma[b]))[0] : undefined;
    const piores = empsComAtv.filter(e => pctDe(valorDe(e)) < 100)
      .sort((a, b) => pctDe(valorDe(a)) - pctDe(valorDe(b))).slice(0, 3);
    const alerta = (piorSetor !== undefined || piores.length) ? `
      <div class="stg-alerta">
        ${piorSetor !== undefined ? `<button type="button" class="stg-alerta-setor" data-setor-filtro="${_txt(piorSetor)}">⚠ Mais atrasado: <strong>${_txt(nomeSetor(piorSetor))}</strong> ${pctDe(soma[piorSetor])}% · ${soma[piorSetor].total - soma[piorSetor].concluidas} faltam</button>` : ''}
        ${piores.length ? `<span class="stg-alerta-rot">Empresas mais atrasadas${sel !== null ? ' em ' + _txt(nomeSetor(sel)) : ''}:</span>
          ${piores.map(e => `<button type="button" class="stg-emp-chip" data-emp-detalhe="${e.empresa.id}">${_txt(e.empresa.nome)} <b style="color:${this._statusColor(pctDe(valorDe(e)))}">${pctDe(valorDe(e))}%</b></button>`).join('')}` : ''}
      </div>` : `<div class="stg-alerta"><span class="stg-ok">✓ Tudo em dia em ${this.periodo}</span></div>`;

    const cardSetor = s => {
      const v = soma[s], p = pctDe(v), c = this._statusColor(p);
      return `<button type="button" class="stg-setor${sel === s ? ' ativo' : ''}" data-setor-filtro="${_txt(s)}">
        <div class="stg-setor-topo"><span>${_txt(nomeSetor(s))}</span><strong style="color:${c}">${p}%</strong></div>
        <div class="status-progress-track"><div class="status-progress-fill" style="width:${p}%;background:${c}"></div></div>
        <div class="stg-setor-info">${v.concluidas}/${v.total} atividades</div>
      </button>`;
    };

    summaryEl.innerHTML = `
      <div class="card status-summary-card ste-cab">
        <div class="ste-topo">
          <div class="ste-anel stg-anel">
            <svg width="100" height="100" viewBox="0 0 100 100" style="transform:rotate(-90deg)">
              <circle cx="50" cy="50" r="${R}" fill="none" stroke="#edf2f7" stroke-width="10"/>
              <circle cx="50" cy="50" r="${R}" fill="none" stroke="${cor}" stroke-width="10" stroke-linecap="round"
                stroke-dasharray="${CIRC.toFixed(2)}" stroke-dashoffset="${(CIRC * (1 - pctGeral / 100)).toFixed(2)}"/>
            </svg>
            <div class="ste-anel-txt"><strong style="color:${cor};font-size:1.45rem">${pctGeral}%</strong><span>${this.periodo}</span></div>
          </div>
          <div class="ste-id">
            <div class="ste-nome">${sel === null ? 'Progresso geral' : _txt(nomeSetor(sel))}${sel !== null ? ' <button type="button" class="stg-limpar" data-setor-filtro="__todos__">× todos os setores</button>' : ''}</div>
            <div style="font-size:0.84rem;color:#64748b;margin-top:4px"><strong style="color:#1e293b">${totalConc}</strong> de ${totalAtv} atividades feitas em ${nomeMes[mesSel - 1].toLowerCase()}</div>
          </div>
          ${regua}
          <div class="stg-numeros">${numeros.map(([v, l]) => `<div><strong>${v}</strong><span>${l}</span></div>`).join('')}</div>
        </div>
        ${alerta}
        ${setores.length > 1 ? `<div class="stg-setores">${setores.map(cardSetor).join('')}</div>` : ''}
      </div>`;

    summaryEl.querySelectorAll('[data-ir-periodo]').forEach(b => b.addEventListener('click', () => this._irParaPeriodo(b.dataset.irPeriodo)));
    summaryEl.querySelectorAll('[data-setor-filtro]').forEach(b => b.addEventListener('click', () => {
      if (!viewEmp) { this._statusView = 'empresas'; document.querySelectorAll('.btn-status-view').forEach(x => x.classList.toggle('active', x.dataset.view === 'empresas')); }
      const v = b.dataset.setorFiltro;
      this._statusSetor = v === '__todos__' || this._statusSetor === v ? null : v;
      this._renderStatusContent();
    }));
    summaryEl.querySelectorAll('[data-emp-detalhe]').forEach(b => b.addEventListener('click', () => {
      const emp = geral.find(e => e.empresa.id === parseInt(b.dataset.empDetalhe));
      if (!emp) return;
      if (sel !== null) { this._stEmpSetor = sel; this._stEmpSetorDe = emp.empresa.id; }
      this._statusEmpresaDetalhe = emp;
      this._renderStatusContent();
    }));
  }

  _renderStatusColaboradores() {
    const content = document.getElementById('status-main-content');
    if (!content || !this._statusData) return;
    const { colaboradores } = this._statusData;
    const search = (this._statusSearch || '').toLowerCase();
    const CIRC = 201.06;

    let filtered = colaboradores;
    if (search) {
      filtered = colaboradores.filter(col =>
        col.colaborador.nome.toLowerCase().includes(search) ||
        col.empresas.some(e => e.empresa.nome.toLowerCase().includes(search))
      );
    }

    if (filtered.length === 0) {
      content.innerHTML = `<div class="empty-state"><div class="empty-state-icon">👥</div><div class="empty-state-text">Nenhum colaborador encontrado</div></div>`;
      return;
    }

    content.innerHTML = `<div class="status-collab-grid">
      ${filtered.map(col => {
        // O % conta só a carteira (empresas vinculadas); as eventuais aparecem à parte
        const pct = col.pct, concluidas = col.concluidas, totalAtv = col.total_atividades, totalEmpresas = col.total_empresas;
        const nEventuais = (col.eventuais || []).length;
        const cor = totalEmpresas ? this._statusColor(pct) : '#cbd5e1';
        const offset = (CIRC * (1 - pct / 100)).toFixed(2);
        const iniciais = col.colaborador.nome.split(' ').filter(Boolean).map(p => p[0]).slice(0, 2).join('').toUpperCase();
        const fotoAvatar = col.colaborador.foto
          ? `<img src="${col.colaborador.foto}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
          : iniciais;
        return `
          <div class="collab-status-card collab-clicavel" data-colid="${col.colaborador.id}">
            <div class="collab-ring-wrap">
              <svg width="80" height="80" viewBox="0 0 80 80" style="transform:rotate(-90deg)">
                <circle cx="40" cy="40" r="32" fill="none" stroke="#e2e8f0" stroke-width="7"/>
                <circle cx="40" cy="40" r="32" fill="none" stroke="${cor}" stroke-width="7"
                  stroke-dasharray="${CIRC}" stroke-dashoffset="${offset}" stroke-linecap="round"/>
              </svg>
              <div class="collab-ring-avatar" style="${col.colaborador.foto ? 'background:transparent' : ''}">${fotoAvatar}</div>
            </div>
            <div class="collab-card-name">${col.colaborador.nome}</div>
            <div class="collab-card-role">${col.colaborador.funcao || 'Usuário'}</div>
            <div class="collab-card-pct" style="color:${cor}">${totalEmpresas ? pct + '%' : '—'}</div>
            <div class="collab-card-info">${totalEmpresas
              ? `${concluidas}/${totalAtv} atividades · ${totalEmpresas} na carteira`
              : 'Nenhuma empresa na carteira'}</div>
            ${nEventuais ? `<div class="collab-card-info" style="color:#805ad5">+ ${nEventuais} eventua${nEventuais !== 1 ? 'is' : 'l'}</div>` : ''}
            <div class="collab-card-detail">Ver detalhes →</div>
          </div>`;
      }).join('')}
    </div>`;

    content.querySelectorAll('.collab-clicavel').forEach(card => {
      card.addEventListener('click', () => {
        const colId = String(card.dataset.colid);
        const colObj = this._statusData?.colaboradores.find(c => String(c.colaborador.id) === colId);
        if (colObj) {
          this._statusColabDetalhe = colObj;
          this._renderStatusContent();
        }
      });
    });
  }

  _renderCollabDetalhe(col) {
    const summaryEl = document.getElementById('status-summary-area');
    const content   = document.getElementById('status-main-content');
    if (!summaryEl || !content) return;

    // Carteira (vinculadas, contam no %) e eventuais (buscadas ou mexidas no ano, não contam)
    const empresasToShow = [...col.empresas];
    const eventuais = col.eventuais || [];

    const cor      = this._statusColor(col.pct);
    const iniciais = col.colaborador.nome.split(' ').filter(Boolean).map(p => p[0]).slice(0, 2).join('').toUpperCase();
    const completas = empresasToShow.filter(e => e.pct === 100).length;
    const R = 22, CIRC2 = (2 * Math.PI * R).toFixed(2);
    const offset2 = (2 * Math.PI * R * (1 - col.pct / 100)).toFixed(2);
    const detalheAvatarInner = col.colaborador.foto
      ? `<img src="${col.colaborador.foto}" style="width:100%;height:100%;object-fit:cover;border-radius:50%">`
      : iniciais;

    summaryEl.innerHTML = `
      <div class="card status-summary-card">
        <div class="collab-detalhe-header">
          <button class="btn btn-secondary btn-sm" id="btn-collab-voltar">← Voltar</button>
          <div style="display:flex;align-items:center;gap:12px">
            <div style="position:relative;width:52px;height:52px;flex-shrink:0">
              <svg width="52" height="52" viewBox="0 0 52 52" style="transform:rotate(-90deg);position:absolute;top:0;left:0">
                <circle cx="26" cy="26" r="${R}" fill="none" stroke="#e2e8f0" stroke-width="5"/>
                <circle cx="26" cy="26" r="${R}" fill="none" stroke="${cor}" stroke-width="5"
                  stroke-dasharray="${CIRC2}" stroke-dashoffset="${offset2}" stroke-linecap="round"/>
              </svg>
              <div style="position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:34px;height:34px;border-radius:50%;background:${col.colaborador.foto ? 'transparent' : '#3498db'};color:#fff;font-size:0.82rem;font-weight:700;display:flex;align-items:center;justify-content:center;overflow:hidden">${detalheAvatarInner}</div>
            </div>
            <div>
              <div style="font-weight:700;font-size:1rem;color:#2d3748">${col.colaborador.nome}</div>
              <div style="font-size:0.78rem;color:#718096">${col.colaborador.funcao || 'Usuário'}</div>
            </div>
          </div>
          <div class="collab-detalhe-stats">
            <div class="summary-stat"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4a5568" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="1"/><path d="M16 3H8a1 1 0 0 0-1 1v3h10V4a1 1 0 0 0-1-1z"/></svg></div><div class="summary-stat-value" style="color:#2d3748">${empresasToShow.length}</div><div class="summary-stat-label">Na carteira</div></div>
            ${eventuais.length ? `<div class="summary-stat"><div class="summary-stat-icon" style="color:#805ad5;font-size:0.9rem">📍</div><div class="summary-stat-value" style="color:#805ad5">${eventuais.length}</div><div class="summary-stat-label">Eventuais</div></div>` : ''}
            <div class="summary-stat"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#27ae60" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div><div class="summary-stat-value" style="color:#27ae60">${completas}</div><div class="summary-stat-label">100%</div></div>
            <div class="summary-stat summary-stat-blue"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3498db" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="4" rx="1"/><path d="M14 4h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h3"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="16" x2="13" y2="16"/></svg></div><div class="summary-stat-value" style="color:#3498db">${col.concluidas}/${col.total_atividades}</div><div class="summary-stat-label">Feitas</div></div>
            <div class="summary-stat summary-stat-pink"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="${cor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg></div><div class="summary-stat-value" style="color:${cor}">${col.pct}%</div><div class="summary-stat-label">Progresso</div></div>
          </div>
        </div>
        <div class="status-progress-label" style="margin-top:12px">Progresso da carteira (${col.pct}%)</div>
        <div class="status-progress-track">
          <div class="status-progress-fill" style="width:${col.pct}%;background:${cor}"></div>
        </div>
      </div>`;

    document.getElementById('btn-collab-voltar')?.addEventListener('click', () => {
      this._statusColabDetalhe = null;
      this._renderStatusContent();
    });

    const CIRC = 201.06;
    const cardEmpresa = (e, eventual) => {
        const cor2   = this._statusColor(e.pct);
        const offset = (CIRC * (1 - e.pct / 100)).toFixed(2);
        const fixadaBadge = eventual
          ? `<div style="font-size:0.65rem;font-weight:700;color:#805ad5;background:#faf5ff;border:1px solid #d6bcfa;padding:1px 7px;border-radius:10px;margin-top:2px;display:inline-block">📍 Eventual</div>`
          : '';
        return `
          <div class="collab-status-card collab-clicavel" data-empid="${e.empresa.id}" style="cursor:pointer${eventual ? ';background:#fdfcff;border-style:dashed' : ''}">
            <div class="collab-ring-wrap">
              <svg width="80" height="80" viewBox="0 0 80 80" style="transform:rotate(-90deg)">
                <circle cx="40" cy="40" r="32" fill="none" stroke="#e2e8f0" stroke-width="7"/>
                <circle cx="40" cy="40" r="32" fill="none" stroke="${cor2}" stroke-width="7"
                  stroke-dasharray="${CIRC}" stroke-dashoffset="${offset}" stroke-linecap="round"/>
              </svg>
              <div class="collab-ring-avatar" style="background:#f8fafc;color:#4a5568;font-size:0.72rem;font-weight:700">
                ${e.empresa.codigo_interno || '—'}
              </div>
            </div>
            <div class="collab-card-name">${e.empresa.nome}</div>
            ${e.empresa.regime_tributario ? `<div class="collab-card-role">${e.empresa.regime_tributario}</div>` : '<div class="collab-card-role">&nbsp;</div>'}
            <div class="collab-card-pct" style="color:${cor2}">${e.pct}%</div>
            <div class="collab-card-info">${e.concluidas}/${e.total} atividades · ${e.pendentes} pendente${e.pendentes !== 1 ? 's' : ''}</div>
            ${fixadaBadge}
            <div class="collab-card-detail">Ver detalhes →</div>
          </div>`;
    };
    const titulo = (txt, sub) => `<div style="display:flex;align-items:baseline;gap:10px;margin:4px 2px 10px"><h3 style="margin:0;font-size:0.95rem;color:#1e293b">${txt}</h3><span style="font-size:0.76rem;color:#94a3b8">${sub}</span></div>`;
    content.innerHTML =
      titulo('Carteira', 'empresas vinculadas — contam no %') +
      (empresasToShow.length
        ? `<div class="status-collab-grid">${empresasToShow.map(e => cardEmpresa(e, false)).join('')}</div>`
        : `<div class="card" style="color:#64748b;font-size:0.86rem">Nenhuma empresa vinculada. Vincule a carteira em <strong>Colaboradores</strong>, no botão 🏢 da pessoa.</div>`) +
      (eventuais.length
        ? `<div style="margin-top:22px">${titulo('Eventuais', 'buscadas ou mexidas no ano — não contam no %')}
            <div class="status-collab-grid">${eventuais.map(e => cardEmpresa(e, true)).join('')}</div></div>`
        : '');

    content.querySelectorAll('.collab-clicavel[data-empid]').forEach(card => {
      card.addEventListener('click', () => {
        const empId   = parseInt(card.dataset.empid);
        const empData = this._statusData?.geral?.find(e => e.empresa.id === empId);
        if (empData) {
          this._statusEmpresaDetalhe = empData;
          this._renderStatusContent();
        }
      });
    });
  }

  _renderStatusEmpresas() {
    const content = document.getElementById('status-main-content');
    if (!content || !this._statusData) return;
    const { geral } = this._statusData;
    const search = (this._statusSearch || '').toLowerCase();
    const regime = this._statusRegime || '';
    const CIRC = 201.06;

    // Com um setor escolhido no topo, cada empresa mostra o % só dele, da mais atrasada para a mais adiantada
    const sel = this._statusSetor ?? null;
    let filtered = sel === null ? geral : geral
      .map(e => {
        const v = e.por_setor?.[sel] || { total: 0, concluidas: 0 };
        return { ...e, total: v.total, concluidas: v.concluidas, pendentes: v.total - v.concluidas, pct: v.total ? Math.round(v.concluidas / v.total * 100) : 0 };
      })
      .filter(e => e.total > 0)
      .sort((a, b) => a.pct - b.pct || a.empresa.nome.localeCompare(b.empresa.nome));
    if (search) filtered = filtered.filter(e =>
      e.empresa.nome.toLowerCase().includes(search) ||
      String(e.empresa.codigo_interno).includes(search)
    );
    if (regime) filtered = filtered.filter(e =>
      (e.empresa.regime_tributario || '').toLowerCase() === regime.toLowerCase()
    );

    const regimes = [...new Set(geral.map(e => e.empresa.regime_tributario).filter(Boolean))].sort();
    const regimeFilter = regimes.length > 0 ? `
      <div class="regime-filter">
        <button class="btn-regime${!regime ? ' active' : ''}" data-regime="">Todos</button>
        ${regimes.map(r => `<button class="btn-regime${regime === r ? ' active' : ''}" data-regime="${r}">${r}</button>`).join('')}
      </div>` : '';

    if (filtered.length === 0) {
      content.innerHTML = regimeFilter + '<div class="empty-state"><div class="empty-state-icon">🏢</div><div class="empty-state-text">Nenhuma empresa encontrada</div></div>';
      return;
    }

    content.innerHTML = regimeFilter + `<div class="status-collab-grid">
      ${filtered.map(e => {
        const cor    = this._statusColor(e.pct);
        const offset = (CIRC * (1 - e.pct / 100)).toFixed(2);
        return `
          <div class="collab-status-card collab-clicavel" data-empid="${e.empresa.id}" style="cursor:pointer">
            <div class="collab-ring-wrap">
              <svg width="80" height="80" viewBox="0 0 80 80" style="transform:rotate(-90deg)">
                <circle cx="40" cy="40" r="32" fill="none" stroke="#e2e8f0" stroke-width="7"/>
                <circle cx="40" cy="40" r="32" fill="none" stroke="${cor}" stroke-width="7"
                  stroke-dasharray="${CIRC}" stroke-dashoffset="${offset}" stroke-linecap="round"/>
              </svg>
              <div class="collab-ring-avatar" style="background:#f8fafc;color:#4a5568;font-size:0.72rem;font-weight:700">
                ${e.empresa.codigo_interno || '—'}
              </div>
            </div>
            <div class="collab-card-name">${e.empresa.nome}</div>
            ${e.empresa.regime_tributario ? `<div class="collab-card-role">${e.empresa.regime_tributario}</div>` : '<div class="collab-card-role">&nbsp;</div>'}
            <div class="collab-card-pct" style="color:${cor}">${e.pct}%</div>
            <div class="collab-card-info">${e.concluidas}/${e.total} atividades · ${e.pendentes} pendente${e.pendentes !== 1 ? 's' : ''}</div>
            <div class="collab-card-detail">Ver detalhes →</div>
          </div>`;
      }).join('')}
    </div>`;

    content.querySelectorAll('.btn-regime').forEach(btn => {
      btn.addEventListener('click', () => {
        this._statusRegime = btn.dataset.regime;
        this._renderStatusEmpresas();
      });
    });

    content.querySelectorAll('.collab-clicavel[data-empid]').forEach(card => {
      card.addEventListener('click', () => {
        const empId = parseInt(card.dataset.empid);
        const empData = this._statusData.geral.find(e => e.empresa.id === empId);
        if (empData) {
          if (sel !== null) { this._stEmpSetor = sel; this._stEmpSetorDe = empId; }
          this._statusEmpresaDetalhe = empData;
          this._renderStatusContent();
        }
      });
    });
  }

  async _renderEmpresaDetalhe(empData) {
    const summaryEl = document.getElementById('status-summary-area');
    const content   = document.getElementById('status-main-content');
    if (!summaryEl || !content) return;

    const nomeMes = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
    const anoAtual = this.periodo ? parseInt(this.periodo.split('/')[1]) : new Date().getFullYear();

    // Cabeçalho da empresa: pinta já o nome e, depois de carregar, a régua do ano, o anel do mês e o alerta
    const iniciais = (empData.empresa.nome || '?').split(/\s+/).filter(w => w.length > 2 || /^[A-Z0-9]/.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
    const responsaveis = (this._statusData?.colaboradores || [])
      .filter(c => c.empresas.some(e => e.empresa.id === empData.empresa.id)).map(c => c.colaborador.nome.split(' ')[0]);
    const pintarCabecalho = info => {
      const pct = info ? info.pct : empData.pct, c = this._statusColor(pct);
      const R = 30, CIRC = 2 * Math.PI * R;
      const chips = [
        empData.empresa.codigo_interno ? `#${_txt(empData.empresa.codigo_interno)}` : '',
        empData.empresa.regime_tributario ? _txt(empData.empresa.regime_tributario) : '',
        responsaveis.length ? `👤 ${_txt(responsaveis.join(', '))}` : ''
      ].filter(Boolean).map(t => `<span class="ste-chip">${t}</span>`).join('');
      const regua = info ? `
        <div class="ste-regua" title="% feito de cada mês (atividades mensais)">
          ${info.meses.map((m, k) => `
            <button type="button" class="ste-mes${m.atual ? ' atual' : ''}${m.futuro ? ' futuro' : ''}" data-preencher-mes="${m.per}" title="${nomeMes[k]}: ${m.futuro ? 'a vencer' : m.pct + '% feito'}">
              <span class="ste-barra"><i style="height:${m.futuro ? 0 : Math.max(m.pct, 4)}%;background:${m.futuro ? 'transparent' : this._statusColor(m.pct)}"></i></span>
              <span class="ste-mes-nome">${nomeMes[k].slice(0, 1)}</span>
            </button>`).join('')}
        </div>` : '<div class="ste-regua"></div>';
      const alerta = info?.pior ? `
        <button type="button" class="ste-alerta" data-ir-setor="${_txt(info.pior.nome)}">
          <span>⚠</span> Mais atrasado: <strong>${_txt(info.pior.nome || 'Sem setor')}</strong> — ${info.pior.atrasos} pendência${info.pior.atrasos !== 1 ? 's' : ''}${info.pior.maisAntigo <= 12 ? ` desde ${nomeMes[info.pior.maisAntigo - 1].toLowerCase()}` : ''} <em>ver →</em>
        </button>` : info ? `<div class="ste-alerta ok">✓ Nenhuma pendência até ${nomeMes[info.mesLimite - 1].toLowerCase()}</div>` : '';
      summaryEl.innerHTML = `
        <div class="card status-summary-card ste-cab">
          <div class="ste-topo">
            <button class="btn btn-secondary btn-sm" id="btn-emp-voltar">← Voltar</button>
            <div class="ste-selo" style="background:linear-gradient(135deg, ${c}, ${c}cc)">${_txt(iniciais)}</div>
            <div class="ste-id">
              <div class="ste-nome">${_txt(empData.empresa.nome)}</div>
              <div class="ste-chips">${chips}</div>
            </div>
            ${regua}
            <div class="ste-anel">
              <svg width="76" height="76" viewBox="0 0 76 76" style="transform:rotate(-90deg)">
                <circle cx="38" cy="38" r="${R}" fill="none" stroke="#edf2f7" stroke-width="8"/>
                <circle cx="38" cy="38" r="${R}" fill="none" stroke="${c}" stroke-width="8" stroke-linecap="round"
                  stroke-dasharray="${CIRC.toFixed(2)}" stroke-dashoffset="${(CIRC * (1 - pct / 100)).toFixed(2)}"/>
              </svg>
              <div class="ste-anel-txt"><strong style="color:${c}">${pct}%</strong><span>${this.periodo}</span></div>
            </div>
            <div class="ste-numeros">
              <div><strong style="color:#16a34a">${info ? info.ok : empData.ok}</strong> feitas</div>
              <div><strong style="color:#64748b">${info ? info.na : empData.nao_aplicavel}</strong> N/A</div>
              <div><strong style="color:#dc2626">${info ? info.faltam : empData.pendentes}</strong> faltam</div>
            </div>
          </div>
          ${alerta}
        </div>`;
      document.getElementById('btn-emp-voltar')?.addEventListener('click', () => {
        this._statusEmpresaDetalhe = null;
        this._renderStatusContent();
      });
      summaryEl.querySelectorAll('[data-preencher-mes]').forEach(b => b.addEventListener('click', () => this._abrirModalPreencher([b.dataset.preencherMes])));
      summaryEl.querySelector('[data-ir-setor]')?.addEventListener('click', e => {
        this._stEmpSetor = e.currentTarget.dataset.irSetor;
        this._renderEmpresaDetalhe(empData);
      });
    };
    pintarCabecalho(null);

    // Só mostra "carregando" ao abrir; depois de marcar algo, troca direto para não perder a rolagem
    if (String(content.dataset.empresa) !== String(empData.empresa.id) || !content.querySelector('.status-meses'))
      content.innerHTML = '<div class="loading"></div>';
    content.dataset.empresa = empData.empresa.id;

    const empresa = empData.empresa;
    let atividades, historicoAno, filiais, integrados;
    try {
      [atividades, historicoAno, filiais, integrados] = await Promise.all([
        this.api(`/api/empresas/${empresa.id}/atividades`),
        this.api(`/api/historico?empresa_id=${empresa.id}&ano=${anoAtual}`),
        this.api(`/api/empresas/${empresa.id}/filiais`),
        this.api(`/api/empresas/${empresa.id}/grupos-integrados`)
      ]);
    } catch (e) {
      if (this._statusEmpresaDetalhe === empData) content.innerHTML = `<div class="card desemp-vazio">Erro ao carregar: ${_txt(e.message)}</div>`;
      return;
    }
    if (this._statusEmpresaDetalhe !== empData) return; // trocou de empresa enquanto carregava

    const habilitadas = atividades.filter(a => a.habilitada);
    const anuaisIds   = this._idsAtividadesAnuais(habilitadas, empresa.regime_tributario || '');
    const registros   = {};   // '05/2026:12' -> registro
    const registroAno = {};   // 12 -> registro de qualquer mês (atividades anuais)
    historicoAno.forEach(h => { registros[h.periodo + ':' + h.atividade_id] ||= h; registroAno[h.atividade_id] ||= h; });

    // Meses que já deviam estar feitos: até o mês selecionado no topo
    const mesLimite = this.periodo ? parseInt(this.periodo.split('/')[0]) : 12;
    const perDe = i => String(i).padStart(2, '0') + '/' + anoAtual;
    const regMes = (a, i) => registros[perDe(i) + ':' + a.atividade_id];
    const atrasosDe = a => anuaisIds.has(a.atividade_id)
      ? (registroAno[a.atividade_id] ? [] : [0])
      : Array.from({ length: mesLimite }, (_, k) => k + 1).filter(i => !regMes(a, i));

    // ── Resumo por setor ─────────────────────────────────────────────────
    const setores = {};
    habilitadas.forEach(a => {
      const s = setores[a.setor || ''] ||= { nome: a.setor || '', atvs: [], feitasPeriodo: 0, atrasos: 0, maisAntigo: 13 };
      s.atvs.push(a);
      const anual = anuaisIds.has(a.atividade_id);
      if (anual ? registroAno[a.atividade_id] : registros[this.periodo + ':' + a.atividade_id]) s.feitasPeriodo++;
      const at = atrasosDe(a);
      s.atrasos += at.length;
      if (at.length) s.maisAntigo = Math.min(s.maisAntigo, at[0] || 1);
    });
    const lista = Object.values(setores).sort((a, b) => b.atrasos - a.atrasos || a.nome.localeCompare(b.nome));
    if (this._stEmpSetorDe !== empresa.id || !(this._stEmpSetor in setores || this._stEmpSetor === '__todos__')) {
      this._stEmpSetorDe = empresa.id;
      this._stEmpSetor = lista.length > 1 ? (lista[0].atrasos ? lista[0].nome : '__todos__') : '__todos__';
    }
    const soFalta = this._stSoFalta ?? true;
    const nomeSetor = n => n || 'Sem setor';
    {
      const mensais = habilitadas.filter(a => !anuaisIds.has(a.atividade_id));
      const anuais  = habilitadas.filter(a => anuaisIds.has(a.atividade_id));
      const regPer  = a => anuaisIds.has(a.atividade_id) ? registroAno[a.atividade_id] : registros[this.periodo + ':' + a.atividade_id];
      const ok = habilitadas.filter(a => regPer(a)?.status === 'OK').length;
      const na = habilitadas.filter(a => regPer(a) && regPer(a).status !== 'OK').length;
      pintarCabecalho({
        pct: habilitadas.length ? Math.round((ok + na) / habilitadas.length * 100) : 0,
        ok, na, faltam: habilitadas.length - ok - na, mesLimite,
        pior: lista.find(s => s.atrasos) || null,
        meses: Array.from({ length: 12 }, (_, k) => {
          const i = k + 1, feitas = mensais.filter(a => regMes(a, i)).length;
          return { per: perDe(i), atual: perDe(i) === this.periodo, futuro: i > mesLimite,
                   pct: mensais.length ? Math.round(feitas / mensais.length * 100) : (anuais.length ? 0 : 100) };
        })
      });
    }
    const mesCurto = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];

    const cardSetor = (chave, titulo, atvs, feitas, atrasos, maisAntigo) => {
      const pct = atvs ? Math.round(feitas / atvs * 100) : 0, c = this._statusColor(pct);
      const ativo = this._stEmpSetor === chave;
      return `<button type="button" class="st-setor-card${ativo ? ' ativo' : ''}" data-setor="${_txt(chave)}">
        <div class="st-setor-topo"><span>${_txt(titulo)}</span><strong style="color:${c}">${pct}%</strong></div>
        <div class="status-progress-track"><div class="status-progress-fill" style="width:${pct}%;background:${c}"></div></div>
        <div class="st-setor-info">${feitas}/${atvs} em ${this.periodo}</div>
        <div class="st-setor-atraso ${atrasos ? '' : 'emdia'}">${atrasos
          ? `${atrasos} pendência${atrasos !== 1 ? 's' : ''} no ano${maisAntigo <= 12 ? ` · desde ${nomeMes[maisAntigo - 1].toLowerCase()}` : ''}`
          : 'Em dia'}</div>
      </button>`;
    };
    const tot = lista.reduce((t, s) => ({ atvs: t.atvs + s.atvs.length, feitas: t.feitas + s.feitasPeriodo, atrasos: t.atrasos + s.atrasos, antigo: Math.min(t.antigo, s.maisAntigo) }), { atvs: 0, feitas: 0, atrasos: 0, antigo: 13 });
    const cardsHtml = (lista.length > 1 ? cardSetor('__todos__', 'Todos os setores', tot.atvs, tot.feitas, tot.atrasos, tot.antigo) : '') +
      lista.map(s => cardSetor(s.nome, nomeSetor(s.nome), s.atvs.length, s.feitasPeriodo, s.atrasos, s.maisAntigo)).join('');

    // ── Grade: atividades x meses do setor escolhido ─────────────────────
    const escolhidos = this._stEmpSetor === '__todos__' ? lista : lista.filter(s => s.nome === this._stEmpSetor);
    const celula = (a, i) => {
      const per = perDe(i), h = regMes(a, i);
      const st = h ? (h.status === 'OK' ? 'ok' : 'na') : (i <= mesLimite ? 'falta' : 'futuro');
      const dica = h ? `${h.status}, por ${h.usuario || '—'} em ${h.data || '—'}${h.observacao ? '\n' + h.observacao : ''}` : `${nomeMes[i - 1]}: ${st === 'falta' ? 'pendente' : 'ainda não venceu'} — clique para preencher`;
      return `<td><button type="button" class="st-cel ${st}${per === this.periodo ? ' atual' : ''}" data-id="${a.atividade_id}" data-nome="${_txt(a.nome)}" data-status="${h ? st.toUpperCase() : ''}" data-grupo="${_txt(a.grupo)}" data-periodo="${per}" title="${_txt(a.nome + '\n' + dica)}">${st === 'ok' ? '✓' : st === 'na' ? '–' : ''}</button></td>`;
    };
    const linhaMensal = a => {
      const n = atrasosDe(a).length;
      return `<tr><th class="st-atv" title="${_txt(a.descricao || a.nome)}">${_txt(a.nome)}</th>${Array.from({ length: 12 }, (_, k) => celula(a, k + 1)).join('')}<td class="st-falta-n">${n ? n : ''}</td></tr>`;
    };
    const linhaAnual = a => {
      const h = registroAno[a.atividade_id];
      const st = h ? (h.status === 'OK' ? 'ok' : 'na') : 'falta';
      const per = h?.periodo || this.periodo;
      return `<tr><th class="st-atv">${_txt(a.nome)}</th><td colspan="12" class="st-anual-cel">
        <button type="button" class="st-cel ${st}" data-id="${a.atividade_id}" data-nome="${_txt(a.nome)}" data-status="${h ? st.toUpperCase() : ''}" data-grupo="${_txt(a.grupo)}" data-periodo="${per}">${st === 'ok' ? '✓' : st === 'na' ? '–' : ''}</button>
        <span>${h ? `${h.status === 'OK' ? 'Feito' : 'Não aplicável'} em ${per}${h.usuario ? ' por ' + _txt(h.usuario) : ''}` : `Pendente em ${anoAtual}`}</span></td><td class="st-falta-n">${h ? '' : 1}</td></tr>`;
    };
    const blocoSetor = s => {
      const grupos = {};
      s.atvs.forEach(a => { (grupos[a.grupo || 'Geral'] ||= []).push(a); });
      const linhas = Object.keys(grupos).sort().map(g => {
        const atvs = grupos[g].filter(a => !soFalta || atrasosDe(a).length);
        if (!atvs.length) return '';
        return `<tr class="st-grupo-linha"><th colspan="14">${_txt(g)}${(this._carregarGruposConfig()[g]?.prazo) ? ` <small>${_txt(this._carregarGruposConfig()[g].prazo)}</small>` : ''}</th></tr>` +
          atvs.map(a => anuaisIds.has(a.atividade_id) ? linhaAnual(a) : linhaMensal(a)).join('');
      }).join('');
      return `${this._stEmpSetor === '__todos__' ? `<tr class="st-setor-linha"><th colspan="14">${_txt(nomeSetor(s.nome))}</th></tr>` : ''}${linhas}`;
    };
    const corpo = escolhidos.map(blocoSetor).join('');
    const grade = !habilitadas.length
      ? '<div class="desemp-vazio">Nenhuma atividade habilitada para esta empresa</div>'
      : !corpo.replace(/<tr class="st-setor-linha">.*?<\/tr>/g, '')
        ? `<div class="st-emdia">✓ Tudo em dia até ${nomeMes[mesLimite - 1].toLowerCase()}${this._stEmpSetor !== '__todos__' ? ' em ' + _txt(nomeSetor(this._stEmpSetor)) : ''}.</div>`
        : `<div class="st-grade-wrap"><table class="st-grade">
            <thead><tr><th class="st-atv">Atividade</th>${mesCurto.map((m, k) => `<th class="${perDe(k + 1) === this.periodo ? 'atual' : ''}${k + 1 > mesLimite ? ' futuro' : ''}"><button type="button" data-preencher="${perDe(k + 1)}" title="Preencher várias atividades de ${nomeMes[k].toLowerCase()}">${m}</button></th>`).join('')}<th title="Pendências até ${nomeMes[mesLimite - 1].toLowerCase()}">Faltam</th></tr></thead>
            <tbody>${corpo}</tbody></table></div>`;

    content.innerHTML = `
      <div class="st-setores status-meses">${cardsHtml}</div>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:12px">
          <h3 style="margin:0">${this._stEmpSetor === '__todos__' ? 'Todos os setores' : _txt(nomeSetor(this._stEmpSetor))} · ${anoAtual}</h3>
          <div style="display:flex;align-items:center;gap:14px;font-size:0.78rem;color:#64748b">
            <span class="st-legenda"><i class="ok">✓</i> feito <i class="na">–</i> não aplicável <i class="falta"></i> pendente <i class="futuro"></i> a vencer</span>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="st-so-falta" ${soFalta ? 'checked' : ''}> Só o que falta</label>
          </div>
        </div>
        ${grade}
      </div>`;

    content.querySelectorAll('.st-setor-card').forEach(btn => btn.addEventListener('click', () => {
      this._stEmpSetor = btn.dataset.setor;
      this._renderEmpresaDetalhe(empData);
    }));
    document.getElementById('st-so-falta')?.addEventListener('change', e => {
      this._stSoFalta = e.target.checked;
      this._renderEmpresaDetalhe(empData);
    });
    content.querySelectorAll('.st-cel').forEach(btn => btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id), periodo = btn.dataset.periodo;
      this.abrirModalAtividade(btn, empresa.id, {
        empresa, periodo, historico: registros[periodo + ':' + id] || (anuaisIds.has(id) ? registroAno[id] : undefined),
        atividade: atividades.find(a => a.atividade_id === id),
        filiais: integrados.includes(btn.dataset.grupo || 'Geral') ? filiais : []
      });
    }));
    content.querySelectorAll('[data-preencher]').forEach(btn =>
      btn.addEventListener('click', () => this._abrirModalPreencher([btn.dataset.preencher])));
  }

  // Grava o novo registro antes de apagar o antigo, para não perder nada se a gravação falhar
  async _gravarMarcacao(dados, antigos) {
    const novo = await this.api('/api/historico', { method: 'POST', body: JSON.stringify(dados) });
    if (!novo?.id) throw new Error('o servidor não confirmou a gravação');
    for (const h of antigos) await this.api(`/api/historico/${h.id}`, { method: 'DELETE' });
  }

  // Confirmação do modal de atividade quando aberto pelo Status (qualquer empresa e mês)
  async _confirmarAtividadeStatus(ctx, atividadeId, status) {
    const observacao = document.getElementById('modal-atv-obs').value.trim();
    const botoes = document.querySelectorAll('#modal-atv-btns button');
    botoes.forEach(b => { b.disabled = true; });
    try {
      if (status === null) {
        await this.api(`/api/historico/${ctx.historico.id}`, { method: 'DELETE' });
      } else {
        const anexos = [...this._atvAnexosSaved];
        for (const arquivo of this._atvAnexosPending) anexos.push(await this._uploadAnexo(arquivo, `atv_${ctx.empresa.id}_${atividadeId}`));
        const dados = { atividade_id: atividadeId, periodo: ctx.periodo, usuario: this.usuario, status, observacao, anexos,
          ...this._dadosMarcacao(ctx.empresa.id) };
        await this._gravarMarcacao({ ...dados, empresa_id: ctx.empresa.id }, ctx.historico ? [ctx.historico] : []);
        for (const f of ctx.filiais) {
          const antigos = (await this.api(`/api/historico?empresa_id=${f.id}&periodo=${encodeURIComponent(ctx.periodo)}`)).filter(h => h.atividade_id === atividadeId);
          await this._gravarMarcacao({ ...dados, empresa_id: f.id }, antigos);
        }
      }
      document.getElementById('modal-atividade').classList.remove('show');
    } catch (e) {
      console.error(e);
      alert('Erro ao registrar: ' + e.message);
      botoes.forEach(b => { b.disabled = false; });
    }
    if (this.currentTab === 'status') await this._carregarStatus(true);
  }

  _configurarEventosStatus() {
    document.querySelectorAll('.btn-status-view').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.btn-status-view').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this._statusView = btn.dataset.view;
        this._statusSearch = '';
        this._statusRegime = '';
        this._statusColabDetalhe = null;
        this._statusEmpresaDetalhe = null;
        const s = document.getElementById('status-search');
        if (s) s.value = '';
        if (this._statusData) this._renderStatusContent();
      });
    });

    let searchTO;
    const searchEl = document.getElementById('status-search');
    if (searchEl) {
      searchEl.addEventListener('input', () => {
        clearTimeout(searchTO);
        searchTO = setTimeout(() => {
          this._statusSearch = searchEl.value;
          this._statusColabDetalhe = null;
          this._statusEmpresaDetalhe = null;
          if (this._statusData) this._renderStatusContent();
        }, 200);
      });
    }

    const refreshBtn = document.getElementById('btn-status-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => this._carregarStatus());

    document.addEventListener('click', e => {
      if (!e.target.closest('.badge-pendente')) {
        document.querySelectorAll('.pendente-dropdown.open').forEach(d => d.classList.remove('open'));
      }
    });
  }

  async _carregarStatusAnual() {
    const el = document.getElementById('status-main-content');
    const sumEl = document.getElementById('status-summary-area');
    if (el) el.innerHTML = '<div class="loading"></div>';
    if (sumEl) sumEl.innerHTML = '';
    try {
      const ano = this._statusAno || new Date().getFullYear();
      this._statusAnualData = await this.api(`/api/status/anual?ano=${ano}`);
      this._renderStatusAnual();
    } catch (e) {
      if (el) el.innerHTML = `<div class="empty-state"><div class="empty-state-icon">⚠️</div><div class="empty-state-text">Erro ao carregar: ${e.message}</div></div>`;
    }
  }

  _renderStatusAnual() {
    const el = document.getElementById('status-main-content');
    const sumEl = document.getElementById('status-summary-area');
    if (!el || !this._statusAnualData) return;

    const { meses, empresas } = this._statusAnualData;
    const nomeMes = { '01':'Janeiro','02':'Fevereiro','03':'Março','04':'Abril','05':'Maio','06':'Junho',
                      '07':'Julho','08':'Agosto','09':'Setembro','10':'Outubro','11':'Novembro','12':'Dezembro' };
    const search = (this._statusSearch || '').toLowerCase();

    let lista = empresas;
    if (search) lista = lista.filter(e =>
      e.empresa.nome.toLowerCase().includes(search) ||
      String(e.empresa.codigo_interno).includes(search)
    );

    // Cálculos globais
    const totalMesesComAtiv  = lista.reduce((s, e) => s + Object.values(e.meses).filter(m => m.total > 0).length, 0);
    const totalMesesOk       = lista.reduce((s, e) => s + Object.values(e.meses).filter(m => m.pct === 100 && m.total > 0).length, 0);
    const totalMesesPend     = totalMesesComAtiv - totalMesesOk;

    if (sumEl) sumEl.innerHTML = `
      <div class="card status-summary-card" style="margin-bottom:12px">
        <div class="status-summary-cards">
          <div class="summary-stat"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4a5568" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="1"/><path d="M16 3H8a1 1 0 0 0-1 1v3h10V4a1 1 0 0 0-1-1z"/></svg></div><div class="summary-stat-value" style="color:#2d3748">${lista.length}</div><div class="summary-stat-label">Empresas</div></div>
          <div class="summary-stat summary-stat-blue"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#27ae60" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg></div><div class="summary-stat-value" style="color:#27ae60">${totalMesesOk}</div><div class="summary-stat-label">Meses 100%</div></div>
          <div class="summary-stat"><div class="summary-stat-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#e67e22" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg></div><div class="summary-stat-value" style="color:#e67e22">${totalMesesPend}</div><div class="summary-stat-label">Meses pendentes</div></div>
        </div>
      </div>`;

    if (!lista.length) {
      el.innerHTML = '<div class="empty-state"><div class="empty-state-icon"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#cbd5e0" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="15" rx="1"/><path d="M16 3H8a1 1 0 0 0-1 1v3h10V4a1 1 0 0 0-1-1z"/></svg></div><div class="empty-state-text">Nenhuma empresa encontrada</div></div>';
      return;
    }

    el.innerHTML = `<div class="status-emp-grid">${lista.map(e => {
      // Progresso anual ponderado
      const mesesComAtiv = Object.values(e.meses).filter(m => m.total > 0);
      const totalAtv    = mesesComAtiv.reduce((s, m) => s + m.total, 0);
      const totalConc   = mesesComAtiv.reduce((s, m) => s + m.concluidas, 0);
      const pctAnual    = totalAtv > 0 ? Math.round((totalConc / totalAtv) * 100) : 0;
      const cor         = this._statusColor(pctAnual);
      const mesesOk     = mesesComAtiv.filter(m => m.pct === 100).length;
      const mesesPend   = mesesComAtiv.filter(m => m.pct < 100).length;

      // Meses com pendências ordenados
      const mesesPendentes = meses
        .map(per => ({ per, m: e.meses[per] }))
        .filter(({ m }) => m && m.total > 0 && m.pendentes > 0);

      const dropId = `anual-drop-${e.empresa.id}`;
      return `
        <div class="emp-status-card">
          <div class="emp-card-top">
            <div style="flex:1;min-width:0">
              <div class="emp-card-id">${e.empresa.codigo_interno || e.empresa.id}</div>
              <div class="emp-card-nome">${e.empresa.nome}</div>
            </div>
            <div style="text-align:right;margin-left:8px">
              <div class="emp-card-pct" style="color:${cor}">${pctAnual}%</div>
              <div class="emp-card-pct-label">anual</div>
            </div>
          </div>
          <div class="status-progress-track" style="margin-bottom:10px">
            <div class="status-progress-fill" style="width:${pctAnual}%;background:${cor}"></div>
          </div>
          <div class="emp-card-badges">
            <div class="badge-ok" style="display:flex;align-items:center;gap:4px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> ${mesesOk} mes${mesesOk !== 1 ? 'es' : ''} OK</div>
            ${mesesPendentes.length > 0 ? `
              <div class="badge-pendente" data-dropid="${dropId}" style="display:flex;align-items:center;gap:4px">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> ${mesesPend} mes${mesesPend !== 1 ? 'es' : ''} pendentes ▾
                <div class="pendente-dropdown" id="${dropId}" style="min-width:240px">
                  ${mesesPendentes.map(({ per, m }) => {
                    const mesNome = nomeMes[per.split('/')[0]] || per;
                    const grupos = {};
                    for (const p of m.pendentes_lista) {
                      const g = p.grupo || 'Geral';
                      if (!grupos[g]) grupos[g] = [];
                      grupos[g].push(p.nome);
                    }
                    return `
                      <div style="padding:6px 10px 2px;border-top:1px solid #edf2f7;margin-top:4px">
                        <div style="font-size:0.7rem;font-weight:700;color:#3498db;margin-bottom:4px;display:flex;align-items:center;gap:4px"><svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#3498db" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> ${mesNome} — ${m.pendentes} pendente${m.pendentes !== 1 ? 's' : ''}</div>
                        ${Object.entries(grupos).map(([g, ativs]) => `
                          <div class="pdrop-grupo">${g.toUpperCase()}</div>
                          ${ativs.map(nome => `<div class="pdrop-item" style="display:flex;align-items:center;gap:4px"><svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="#e74c3c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> ${nome}</div>`).join('')}
                        `).join('')}
                      </div>`;
                  }).join('')}
                </div>
              </div>` : `<div class="badge-ok" style="background:#f0fff4;border-color:#9ae6b4;color:#22543d;display:flex;align-items:center;gap:4px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#22543d" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Tudo em dia</div>`}
          </div>
        </div>`;
    }).join('')}</div>`;

    el.querySelectorAll('.badge-pendente[data-dropid]').forEach(badge => {
      badge.addEventListener('click', ev => {
        ev.stopPropagation();
        const drop = document.getElementById(badge.dataset.dropid);
        if (drop) {
          el.querySelectorAll('.pendente-dropdown.open').forEach(d => { if (d !== drop) d.classList.remove('open'); });
          drop.classList.toggle('open');
        }
      });
    });
  }

  // ── Relatório ─────────────────────────────────────────────────────────────
  _renderRelatorioShell() {
    return `
      <div class="status-page">
        <div class="card" style="margin-bottom:16px;padding:14px 16px">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:12px">
            <div style="display:flex;align-items:center;gap:7px">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#3498db" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
              <div style="font-size:1.05rem;font-weight:700;color:#2d3748">Relatórios</div>
            </div>
            <button id="btn-rel-refresh" style="display:flex;align-items:center;gap:5px;padding:6px 14px;background:#ebf8ff;border:1px solid #bee3f8;border-radius:8px;color:#2b6cb0;font-weight:600;cursor:pointer;font-size:0.82rem">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
              Atualizar
            </button>
          </div>
          <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
            <button class="rel-subtab-btn active" data-subtab="anotacoes" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #3498db;background:#3498db;color:#fff;font-weight:600;cursor:pointer;font-size:0.85rem">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              Anotações
            </button>
            <button class="rel-subtab-btn" data-subtab="historico" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #e2e8f0;background:#fff;color:#4a5568;font-weight:600;cursor:pointer;font-size:0.85rem">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
              Histórico de Atividades
            </button>
            <button class="rel-subtab-btn" data-subtab="desempenho" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #e2e8f0;background:#fff;color:#4a5568;font-weight:600;cursor:pointer;font-size:0.85rem">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><polyline points="12 9 12 13 14.5 15"/><line x1="9" y1="2" x2="15" y2="2"/></svg>
              Desempenho
            </button>
          </div>
          <div id="rel-filtros-anotacoes">
            <div style="display:flex;gap:10px;flex-wrap:wrap">
              <div style="flex:1;min-width:180px;position:relative;display:flex;align-items:center">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:10px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                <input id="rel-search" type="text" placeholder="Buscar por empresa, código, texto..."
                  style="width:100%;padding:8px 12px 8px 32px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem" autocomplete="off">
              </div>
              <select id="rel-periodo" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff">
                <option value="">Todos os períodos</option>
              </select>
              <select id="rel-usuario" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff">
                <option value="">Todos os usuários</option>
              </select>
              <select id="rel-assunto" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff">
                <option value="">Todos os assuntos</option>
              </select>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:10px;flex-wrap:wrap;gap:8px">
              <div id="rel-summary" style="font-size:0.8rem;color:#718096"></div>
              <div style="display:flex;gap:6px">
                <button class="btn-rel-view${(this._relatorioView||'empresa')==='empresa'?' active':''}" data-view="empresa"
                  style="display:flex;align-items:center;gap:5px;padding:4px 12px;border-radius:7px;border:1.5px solid ${(this._relatorioView||'empresa')==='empresa'?'#3498db':'#e2e8f0'};background:${(this._relatorioView||'empresa')==='empresa'?'#ebf8ff':'#fff'};color:${(this._relatorioView||'empresa')==='empresa'?'#2b6cb0':'#718096'};font-size:0.78rem;font-weight:600;cursor:pointer">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
                  Por Empresa
                </button>
                <button class="btn-rel-view${(this._relatorioView||'empresa')==='lista'?' active':''}" data-view="lista"
                  style="display:flex;align-items:center;gap:5px;padding:4px 12px;border-radius:7px;border:1.5px solid ${(this._relatorioView||'empresa')==='lista'?'#3498db':'#e2e8f0'};background:${(this._relatorioView||'empresa')==='lista'?'#ebf8ff':'#fff'};color:${(this._relatorioView||'empresa')==='lista'?'#2b6cb0':'#718096'};font-size:0.78rem;font-weight:600;cursor:pointer">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
                  Lista
                </button>
              </div>
            </div>
          </div>
          <div id="rel-filtros-historico" style="display:none">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
              <div style="flex:1;min-width:180px;position:relative;display:flex;align-items:center">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:10px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                <input id="hist-search" type="text" placeholder="Buscar por empresa, código, atividade..."
                  style="width:100%;padding:8px 12px 8px 32px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem" autocomplete="off">
              </div>
              <div style="position:relative" id="hist-periodo-wrap">
                <button id="btn-hist-periodo" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff;cursor:pointer;display:flex;align-items:center;gap:6px;white-space:nowrap">
                  <span id="hist-periodo-label">Todos os períodos</span>
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                </button>
                <div id="hist-periodo-dropdown" style="display:none;position:absolute;top:calc(100% + 4px);left:0;z-index:300;background:#fff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.12);min-width:200px;padding:6px 0;max-height:320px;overflow-y:auto">
                  <div class="hist-per-item" data-value="" style="padding:7px 14px;font-size:0.85rem;color:#4a5568;cursor:pointer">Todos os períodos</div>
                  <div id="hist-periodo-anos"></div>
                </div>
              </div>
              <select id="hist-usuario" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff">
                <option value="">Todos os usuários</option>
              </select>
              <select id="hist-status" style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;color:#4a5568;background:#fff">
                <option value="">Todos os status</option>
                <option value="OK">OK</option>
                <option value="Não Aplicável">Não Aplicável</option>
              </select>
            </div>
            <div id="hist-summary" style="margin-top:8px;font-size:0.8rem;color:#718096"></div>
          </div>
          <div id="rel-filtros-desempenho" style="display:none">${this._htmlFiltrosDesempenho()}</div>
        </div>
        <div id="rel-lista" style="display:flex;flex-direction:column;gap:10px">
          <div class="loading"></div>
        </div>
        <div id="desemp-corpo" style="display:none"></div>
      </div>`;
  }

  _configurarEventosRelatorio() {
    this._relatorioSubtab = this._relatorioSubtab || 'anotacoes';
    this._relatorioView   = this._relatorioView   || 'empresa';
    this._histPeriodo     = '';
    this._histAnoAtivo    = null;

    document.getElementById('btn-rel-refresh')?.addEventListener('click', () => this._abrirSubtabRelatorio(this._relatorioSubtab));

    document.querySelectorAll('.rel-subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => this._abrirSubtabRelatorio(btn.dataset.subtab));
    });

    document.querySelectorAll('.btn-rel-view').forEach(btn => {
      btn.addEventListener('click', () => {
        this._relatorioView = btn.dataset.view;
        this._filtrarRelatorio();
      });
    });

    let to;
    document.getElementById('rel-search')?.addEventListener('input', () => {
      clearTimeout(to); to = setTimeout(() => this._filtrarRelatorio(), 200);
    });
    document.getElementById('rel-periodo')?.addEventListener('change', () => this._filtrarRelatorio());
    document.getElementById('rel-usuario')?.addEventListener('change', () => this._filtrarRelatorio());
    document.getElementById('rel-assunto')?.addEventListener('change', () => this._filtrarRelatorio());

    let toH;
    document.getElementById('hist-search')?.addEventListener('input', () => {
      clearTimeout(toH); toH = setTimeout(() => this._filtrarHistorico(), 200);
    });
    document.getElementById('hist-usuario')?.addEventListener('change', () => this._filtrarHistorico());
    document.getElementById('hist-status')?.addEventListener('change', () => this._filtrarHistorico());

    document.getElementById('btn-hist-periodo')?.addEventListener('click', e => {
      e.stopPropagation();
      const dd = document.getElementById('hist-periodo-dropdown');
      if (dd) dd.style.display = dd.style.display === 'none' ? '' : 'none';
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#hist-periodo-wrap')) {
        const dd = document.getElementById('hist-periodo-dropdown');
        if (dd) dd.style.display = 'none';
      }
    });
  }

  // Abre (ou recarrega) uma aba do Relatório: anotacoes, historico ou desempenho
  async _abrirSubtabRelatorio(subtab) {
    this._relatorioSubtab = subtab;
    document.querySelectorAll('.rel-subtab-btn').forEach(b => {
      const ativo = b.dataset.subtab === subtab;
      b.style.background  = ativo ? '#3498db' : '#fff';
      b.style.borderColor = ativo ? '#3498db' : '#e2e8f0';
      b.style.color       = ativo ? '#fff'    : '#4a5568';
    });
    ['anotacoes', 'historico', 'desempenho'].forEach(s => {
      document.getElementById('rel-filtros-' + s).style.display = s === subtab ? '' : 'none';
    });
    document.getElementById('rel-lista').style.display    = subtab === 'desempenho' ? 'none' : 'flex';
    document.getElementById('desemp-corpo').style.display = subtab === 'desempenho' ? '' : 'none';
    if (subtab === 'desempenho') await this._carregarDesempenho();
    else if (subtab === 'historico') await this._carregarHistorico();
    else await this._carregarRelatorio();
  }

  _filtrarRelatorio() {
    if (!this._relatorioNotas) return;
    const q = (document.getElementById('rel-search')?.value || '').toLowerCase();
    const per = document.getElementById('rel-periodo')?.value || '';
    const usuario = document.getElementById('rel-usuario')?.value || '';
    const assunto = document.getElementById('rel-assunto')?.value || '';
    let lista = this._relatorioNotas;
    if (q) lista = lista.filter(n =>
      (n.empresa_nome || '').toLowerCase().includes(q) ||
      (n.empresa_codigo || '').toLowerCase().includes(q) ||
      (n.texto || '').toLowerCase().includes(q) ||
      (n.assunto || '').toLowerCase().includes(q) ||
      (n.usuario || '').toLowerCase().includes(q)
    );
    if (per)     lista = lista.filter(n => n.periodo === per);
    if (usuario) lista = lista.filter(n => n.usuario === usuario);
    if (assunto) lista = lista.filter(n => n.assunto === assunto);
    this._renderRelatorioLista(lista);
  }

  async _carregarRelatorio() {
    const el = document.getElementById('rel-lista');
    if (!el) return;
    el.innerHTML = '<div class="loading"></div>';
    try {
      this._relatorioNotas = await this.api('/api/notas');

      const periodoSel = document.getElementById('rel-periodo');
      if (periodoSel) {
        const periodos = [...new Set(this._relatorioNotas.map(n => n.periodo).filter(Boolean))].sort((a, b) => {
          const [ma, aa] = a.split('/').map(Number);
          const [mb, ab] = b.split('/').map(Number);
          return (ab - aa) || (mb - ma);
        });
        periodoSel.innerHTML = '<option value="">Todos os períodos</option>' +
          periodos.map(p => `<option value="${p}">${p}</option>`).join('');
      }
      const usuarioSel = document.getElementById('rel-usuario');
      if (usuarioSel) {
        const usuarios = [...new Set(this._relatorioNotas.map(n => n.usuario).filter(Boolean))].sort();
        usuarioSel.innerHTML = '<option value="">Todos os usuários</option>' +
          usuarios.map(u => `<option value="${u}">${u}</option>`).join('');
      }
      const assuntoSel = document.getElementById('rel-assunto');
      if (assuntoSel) {
        const assuntos = [...new Set(this._relatorioNotas.map(n => n.assunto).filter(Boolean))].sort();
        assuntoSel.innerHTML = '<option value="">Todos os assuntos</option>' +
          assuntos.map(a => `<option value="${a}">${a}</option>`).join('');
      }
      this._filtrarRelatorio();
    } catch (e) {
      el.innerHTML = `<div style="color:#c53030;padding:20px;text-align:center">Erro ao carregar anotações: ${e.message}</div>`;
    }
  }

  _renderRelatorioLista(lista) {
    const el = document.getElementById('rel-lista');
    if (!el) return;

    const summaryEl = document.getElementById('rel-summary');
    if (summaryEl) {
      if (lista.length) {
        const totalEmpresas = new Set(lista.map(n => n.empresa_id)).size;
        summaryEl.innerHTML = `<span style="font-weight:600;color:#4a5568">${lista.length} anotação${lista.length !== 1 ? 'ões' : ''}</span> em <span style="font-weight:600;color:#4a5568">${totalEmpresas} empresa${totalEmpresas !== 1 ? 's' : ''}</span>`;
      } else {
        summaryEl.innerHTML = '';
      }
    }

    if (!lista.length) {
      el.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:40px;font-size:0.9rem">Nenhuma anotação encontrada</div>';
      return;
    }

    if ((this._relatorioView || 'empresa') === 'empresa') {
      this._renderRelatorioAgrupado(lista, el);
    } else {
      this._renderRelatorioFlat(lista, el);
    }
  }

  _renderRelatorioAgrupado(lista, el) {
    const grupos = {};
    lista.forEach(n => {
      const key = n.empresa_id;
      if (!grupos[key]) grupos[key] = { id: n.empresa_id, nome: n.empresa_nome || '—', codigo: n.empresa_codigo || '', notas: [] };
      grupos[key].notas.push(n);
    });
    const empresas = Object.values(grupos).sort((a, b) => a.nome.localeCompare(b.nome));

    // Grid de cards de empresa
    el.innerHTML = `<div class="status-emp-grid" id="rel-emp-grid">
      ${empresas.map(emp => `
        <div class="emp-status-card rel-emp-card" data-empid="${emp.id}" style="cursor:pointer">
          <div class="emp-card-top">
            <div style="flex:1;min-width:0">
              ${emp.codigo ? `<div class="emp-card-id">${emp.codigo}</div>` : ''}
              <div class="emp-card-nome">${emp.nome}</div>
            </div>
            <div style="text-align:right;flex-shrink:0;margin-left:8px">
              <div style="font-size:1.4rem;font-weight:700;color:#3498db;line-height:1">${emp.notas.length}</div>
              <div style="font-size:0.68rem;color:#a0aec0">nota${emp.notas.length !== 1 ? 's' : ''}</div>
            </div>
          </div>
          <div class="emp-card-badges" style="margin-top:6px">
            <span style="font-size:0.75rem;color:#718096;font-style:italic">Ver anotações →</span>
          </div>
        </div>`).join('')}
    </div>
    <div id="rel-notas-detalhe" style="display:none"></div>`;

    el.querySelectorAll('.rel-emp-card').forEach(card => {
      card.addEventListener('click', () => {
        const empId = parseInt(card.dataset.empid);
        const emp   = empresas.find(e => e.id === empId);
        if (!emp) return;
        const grid   = document.getElementById('rel-emp-grid');
        const detalhe = document.getElementById('rel-notas-detalhe');
        grid.style.display   = 'none';
        detalhe.style.display = 'block';
        this._renderEmpresaDetalheNotas(emp, detalhe);
      });
    });
  }

  _renderRelatorioFlat(lista, el) {
    el.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px">${lista.map(n => `<div class="card" style="padding:0;overflow:hidden">${this._relNotaCard(n, true)}</div>`).join('')}</div>`;
    this._ligarEventosNotasRel(el);
  }

  // ── Detalhe de empresa: novo layout ───────────────────────────────────────
  _renderEmpresaDetalheNotas(emp, container) {
    const todasNotas = emp.notas;

    // Primeira palavra do assunto define a categoria visual
    const catKey = (assunto) => assunto ? assunto.trim().split(/\s+/)[0] : '';

    // Paleta de cores por categoria (primeira palavra)
    const paleta = [
      { border: '#f59e0b', bg: '#fffbeb' }, { border: '#3b82f6', bg: '#eff6ff' },
      { border: '#10b981', bg: '#f0fdf4' }, { border: '#8b5cf6', bg: '#faf5ff' },
      { border: '#ef4444', bg: '#fff1f2' }, { border: '#f97316', bg: '#fff7ed' },
      { border: '#06b6d4', bg: '#ecfeff' }, { border: '#84cc16', bg: '#f7fee7' },
    ];
    const categoriasUnicas = [...new Set(todasNotas.map(n => catKey(n.assunto)).filter(Boolean))].sort();
    const colorMap = {};
    categoriasUnicas.forEach((c, i) => { colorMap[c] = paleta[i % paleta.length]; });
    this._relAssuntoColors = colorMap;  // keyed by catKey now

    // Stats por período
    const recentPeriods = (n) => {
      const list = []; const d = new Date();
      for (let i = 0; i < n; i++) {
        list.push(`${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`);
        d.setMonth(d.getMonth() - 1);
      }
      return new Set(list);
    };
    const periodoAtual = `${String(new Date().getMonth()+1).padStart(2,'0')}/${new Date().getFullYear()}`;
    const p3  = recentPeriods(3);
    const p12 = recentPeriods(12);
    const esteMes = todasNotas.filter(n => n.periodo === periodoAtual).length;
    const tres    = todasNotas.filter(n => p3.has(n.periodo)).length;
    const doze    = todasNotas.filter(n => p12.has(n.periodo)).length;

    // Última anotação
    const ultData = todasNotas.map(n => n.criado_em || n.atualizado_em || '').filter(Boolean).sort().at(-1)?.slice(0,10) || null;

    // Avatar
    const iniciais = emp.nome.split(' ').filter(Boolean).slice(0,2).map(w => w[0]).join('').toUpperCase();
    const avatarCores = ['#3498db','#27ae60','#e67e22','#9b59b6','#e74c3c','#1abc9c','#f39c12','#2980b9'];
    const avatarCor   = avatarCores[emp.id % avatarCores.length];

    // Sidebar: categorias (agrupadas pela 1ª palavra) e usuários
    const cntCat = {}; todasNotas.forEach(n => { const c = catKey(n.assunto); if (c) cntCat[c] = (cntCat[c]||0)+1; });
    const topCats = Object.entries(cntCat).sort((a,b)=>b[1]-a[1]);
    const maxA = topCats[0]?.[1] || 1;

    const cntUsuario = {}; todasNotas.forEach(n => { if (n.usuario) cntUsuario[n.usuario] = (cntUsuario[n.usuario]||0)+1; });
    const topUsuarios = Object.entries(cntUsuario).sort((a,b)=>b[1]-a[1]).slice(0,5);

    // Estado do filtro por categoria (sidebar)
    this._rldCategoria = '';

    // Filtros locais
    const periodos = [...new Set(todasNotas.map(n=>n.periodo).filter(Boolean))].sort((a,b)=>{
      const [ma,ya]=a.split('/').map(Number), [mb,yb]=b.split('/').map(Number);
      return (yb-ya)||(mb-ma);
    });
    const usuarios = [...new Set(todasNotas.map(n=>n.usuario).filter(Boolean))].sort();
    const assuntos = [...new Set(todasNotas.map(n=>n.assunto).filter(Boolean))].sort();

    container.innerHTML = `
      <!-- Breadcrumb -->
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:14px;font-size:0.8rem">
        <button id="btn-rel-voltar" style="background:none;border:none;color:#3498db;cursor:pointer;font-size:0.8rem;padding:0;font-weight:600;display:flex;align-items:center;gap:4px">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
          Anotações
        </button>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
        <span style="color:#2d3748;font-weight:600">${emp.nome}</span>
      </div>

      <!-- Header empresa -->
      <div class="card" style="margin-bottom:12px;padding:16px 20px">
        <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
          <div style="width:50px;height:50px;border-radius:12px;background:${avatarCor};color:#fff;font-weight:800;font-size:1.1rem;display:flex;align-items:center;justify-content:center;flex-shrink:0">${iniciais}</div>
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
              <span style="font-size:1.05rem;font-weight:800;color:#1e293b">${emp.nome}</span>
              <span style="font-size:0.7rem;font-weight:700;color:#16a34a;background:#f0fdf4;border:1px solid #86efac;padding:2px 8px;border-radius:10px">Ativa</span>
            </div>
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:0.76rem;color:#718096">
              ${emp.codigo ? `<span style="display:flex;align-items:center;gap:3px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>Código: ${emp.codigo}</span>` : ''}
              <span style="display:flex;align-items:center;gap:3px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>${todasNotas.length} anotaç${todasNotas.length!==1?'ões':'ão'}</span>
              ${ultData ? `<span style="display:flex;align-items:center;gap:3px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>Última: ${ultData}</span>` : ''}
            </div>
          </div>
          <div style="display:flex;gap:22px;flex-shrink:0">
            <div style="text-align:center"><div style="font-size:1.55rem;font-weight:800;color:#1e293b;line-height:1">${esteMes}</div><div style="font-size:0.67rem;color:#94a3b8;margin-top:2px">Este mês</div></div>
            <div style="text-align:center"><div style="font-size:1.55rem;font-weight:800;color:#1e293b;line-height:1">${tres}</div><div style="font-size:0.67rem;color:#94a3b8;margin-top:2px">3 meses</div></div>
            <div style="text-align:center"><div style="font-size:1.55rem;font-weight:800;color:#1e293b;line-height:1">${doze}</div><div style="font-size:0.67rem;color:#94a3b8;margin-top:2px">12 meses</div></div>
          </div>
        </div>
      </div>

      <!-- Filtros locais -->
      <div class="card" style="margin-bottom:12px;padding:10px 14px">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <div style="flex:1;min-width:150px;position:relative;display:flex;align-items:center">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#a0aec0" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="position:absolute;left:9px;pointer-events:none"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input id="rld-search" type="text" placeholder="Buscar nas anotações..." autocomplete="off"
              style="width:100%;padding:7px 10px 7px 30px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.82rem">
          </div>
          <select id="rld-periodo" style="padding:7px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.82rem;color:#4a5568;background:#fff">
            <option value="">Todos os períodos</option>
            ${periodos.map(p=>`<option value="${p}">${p}</option>`).join('')}
          </select>
          <select id="rld-usuario" style="padding:7px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.82rem;color:#4a5568;background:#fff">
            <option value="">Todos os usuários</option>
            ${usuarios.map(u=>`<option value="${u}">${u}</option>`).join('')}
          </select>
          <select id="rld-assunto" style="padding:7px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.82rem;color:#4a5568;background:#fff">
            <option value="">Todos os assuntos</option>
            ${assuntos.map(a=>`<option value="${a}">${a}</option>`).join('')}
          </select>
          <button id="rld-limpar" style="display:flex;align-items:center;gap:4px;padding:7px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.82rem;background:#fff;color:#718096;cursor:pointer;white-space:nowrap">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            Limpar
          </button>
        </div>
      </div>

      <!-- Conteúdo: lista + sidebar -->
      <div class="rel-detalhe-grid">
        <div>
          <div class="card" style="padding:0;overflow:hidden">
            <div style="display:flex;align-items:center;gap:8px;padding:11px 16px;border-bottom:1px solid #f0f4f8">
              <span style="font-size:0.92rem;font-weight:700;color:#1e293b">Anotações</span>
              <span id="rld-count" style="font-size:0.72rem;font-weight:700;color:#fff;background:#3498db;padding:1px 8px;border-radius:10px">${todasNotas.length}</span>
            </div>
            <div id="rld-lista"></div>
            <div id="rld-mais" style="display:none;padding:10px;text-align:center;border-top:1px solid #f0f4f8">
              <button id="btn-rld-mais" style="padding:6px 20px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;color:#4a5568;font-size:0.82rem;cursor:pointer;font-weight:600">
                Carregar mais
              </button>
            </div>
          </div>
        </div>

        <div class="rel-detalhe-sidebar">
          ${topCats.length ? `
          <div class="card" style="padding:14px">
            <div style="font-size:0.8rem;font-weight:700;color:#1e293b;margin-bottom:4px">Categorias</div>
            <div style="font-size:0.7rem;color:#a0aec0;margin-bottom:10px">Clique para filtrar</div>
            <div style="display:flex;flex-direction:column;gap:6px">
              ${topCats.map(([cat, count]) => {
                const cor = (colorMap[cat] || paleta[0]).border;
                const bg  = (colorMap[cat] || paleta[0]).bg;
                const pct = Math.round((count / maxA) * 100);
                return `<button class="rld-cat-item" data-cat="${cat}"
                  style="width:100%;text-align:left;border:1.5px solid #f0f4f8;border-radius:8px;background:#fff;cursor:pointer;padding:8px 10px;transition:all .15s">
                  <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
                    <div style="display:flex;align-items:center;gap:6px;font-size:0.78rem;font-weight:600;color:#374151;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">
                      <span style="width:10px;height:10px;border-radius:3px;background:${cor};flex-shrink:0;display:inline-block"></span>
                      ${cat}
                    </div>
                    <span style="font-size:0.75rem;font-weight:700;color:#6b7280;flex-shrink:0;margin-left:6px">${count}</span>
                  </div>
                  <div style="height:4px;background:#f1f5f9;border-radius:2px"><div style="height:100%;width:${pct}%;background:${cor};border-radius:2px"></div></div>
                </button>`;
              }).join('')}
            </div>
          </div>` : ''}

          ${topUsuarios.length ? `
          <div class="card" style="padding:14px">
            <div style="font-size:0.8rem;font-weight:700;color:#1e293b;margin-bottom:10px">Top usuários</div>
            <div style="display:flex;flex-direction:column;gap:8px">
              ${topUsuarios.map(([usuario, count]) => {
                const ini = usuario.split(' ').filter(Boolean).slice(0,2).map(w=>w[0]).join('').toUpperCase();
                const uc  = avatarCores[usuario.charCodeAt(0) % avatarCores.length];
                return `<div style="display:flex;align-items:center;gap:8px">
                  <div style="width:27px;height:27px;border-radius:50%;background:${uc};color:#fff;font-size:0.62rem;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ini}</div>
                  <span style="font-size:0.78rem;color:#374151;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${usuario}</span>
                  <span style="font-size:0.75rem;font-weight:700;color:#6b7280">${count}</span>
                </div>`;
              }).join('')}
            </div>
          </div>` : ''}
        </div>
      </div>`;

    // Back button
    document.getElementById('btn-rel-voltar')?.addEventListener('click', () => {
      container.style.display = 'none';
      document.getElementById('rel-emp-grid').style.display = '';
    });

    // Paginação e filtro
    const PER_PAGE = 10;
    let pagina = PER_PAGE;

    const renderLista = () => {
      const search    = (document.getElementById('rld-search')?.value || '').toLowerCase();
      const periodo   = document.getElementById('rld-periodo')?.value || '';
      const usuario   = document.getElementById('rld-usuario')?.value || '';
      const assunto   = document.getElementById('rld-assunto')?.value || '';
      const categoria = this._rldCategoria || '';

      const filtradas = todasNotas.filter(n =>
        (!search    || (n.texto||'').toLowerCase().includes(search) || (n.assunto||'').toLowerCase().includes(search) || (n.usuario||'').toLowerCase().includes(search)) &&
        (!periodo   || n.periodo === periodo) &&
        (!usuario   || n.usuario === usuario) &&
        (!assunto   || n.assunto === assunto) &&
        (!categoria || catKey(n.assunto) === categoria)
      );

      const visiveis = filtradas.slice(0, pagina);
      const listaEl  = document.getElementById('rld-lista');
      const countEl  = document.getElementById('rld-count');
      const maisDiv  = document.getElementById('rld-mais');
      if (!listaEl) return;

      if (countEl) countEl.textContent = filtradas.length;

      if (!filtradas.length) {
        listaEl.innerHTML = `<div style="text-align:center;color:#a0aec0;padding:32px;font-size:0.88rem">Nenhuma anotação encontrada</div>`;
        if (maisDiv) maisDiv.style.display = 'none';
        return;
      }
      listaEl.innerHTML = visiveis.map(n => this._relNotaCardNovo(n)).join('');
      this._ligarEventosNotasRel(listaEl);
      if (maisDiv) maisDiv.style.display = filtradas.length > pagina ? '' : 'none';
    };

    // Clique nas categorias da sidebar
    container.querySelectorAll('.rld-cat-item').forEach(btn => {
      btn.addEventListener('click', () => {
        const cat = btn.dataset.cat;
        const isAtivo = this._rldCategoria === cat;
        this._rldCategoria = isAtivo ? '' : cat;
        container.querySelectorAll('.rld-cat-item').forEach(b => {
          const c = b.dataset.cat;
          const cor = (colorMap[c] || paleta[0]).border;
          const bg  = (colorMap[c] || paleta[0]).bg;
          const sel = this._rldCategoria === c;
          b.style.borderColor = sel ? cor : '#f0f4f8';
          b.style.background  = sel ? bg  : '#fff';
        });
        pagina = PER_PAGE;
        renderLista();
      });
    });

    let st;
    document.getElementById('rld-search')?.addEventListener('input', () => { pagina = PER_PAGE; clearTimeout(st); st = setTimeout(renderLista, 200); });
    ['rld-periodo','rld-usuario','rld-assunto'].forEach(id =>
      document.getElementById(id)?.addEventListener('change', () => { pagina = PER_PAGE; renderLista(); }));
    document.getElementById('rld-limpar')?.addEventListener('click', () => {
      ['rld-search','rld-periodo','rld-usuario','rld-assunto'].forEach(id => { const el = document.getElementById(id); if(el) el.value=''; });
      this._rldCategoria = '';
      container.querySelectorAll('.rld-cat-item').forEach(b => { b.style.borderColor='#f0f4f8'; b.style.background='#fff'; });
      pagina = PER_PAGE; renderLista();
    });
    document.getElementById('btn-rld-mais')?.addEventListener('click', () => { pagina += PER_PAGE; renderLista(); });

    renderLista();
  }

  _relNotaCardNovo(n) {
    const data    = n.atualizado_em || n.criado_em || '';
    const dataFmt = data ? data.slice(0,16).replace('T',' ') : '—';
    const cat     = n.assunto ? n.assunto.trim().split(/\s+/)[0] : '';
    const cores   = (this._relAssuntoColors || {})[cat] || { border: '#3498db', bg: '#eff6ff' };
    const id      = n.id;
    const anexosJson = JSON.stringify(n.anexos || []).replace(/"/g, '&quot;');
    return `
      <div class="rel-nota-card" data-nota-id="${id}" data-assunto="${(n.assunto||'').replace(/"/g,'&quot;')}" data-anexos="${anexosJson}" style="display:flex;border-bottom:1px solid #f0f4f8">
        <div style="width:4px;background:${cores.border};flex-shrink:0"></div>
        <div style="flex:1;padding:11px 14px;min-width:0">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
            <div style="flex:1;min-width:0">
              <div class="rel-view-meta" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px">
                ${n.assunto ? `<span class="rel-badge-assunto" style="font-size:0.72rem;font-weight:700;color:${cores.border};background:${cores.bg};border:1px solid ${cores.border}40;padding:2px 8px;border-radius:8px;display:flex;align-items:center;gap:3px;flex-shrink:0">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="${cores.border}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
                  ${n.assunto}
                </span>` : ''}
                ${n.periodo ? `<span style="font-size:0.71rem;font-weight:600;color:#2563eb;background:#eff6ff;border:1px solid #bfdbfe;padding:2px 7px;border-radius:8px;display:flex;align-items:center;gap:3px;flex-shrink:0">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                  ${n.periodo}
                </span>` : ''}
              </div>
              <div class="rel-nota-texto" style="font-size:0.86rem;color:#374151;line-height:1.55;white-space:pre-wrap">${n.texto || ''}</div>
              <div class="rel-view-anexos">${this._renderAnexosMini(n.anexos)}</div>
              <!-- Formulário de edição (oculto) -->
              <div class="rel-edit-form" style="display:none;margin-top:8px">
                <input class="rel-edit-assunto" type="text" placeholder="Etiqueta (assunto)..."
                  style="width:100%;padding:6px 10px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.83rem;box-sizing:border-box;margin-bottom:6px">
                <textarea class="rel-nota-edit" rows="3" style="width:100%;padding:7px 9px;border:1px solid #3498db;border-radius:6px;font-size:0.86rem;resize:vertical;font-family:inherit;box-sizing:border-box;margin-bottom:8px">${n.texto || ''}</textarea>
                <div class="rel-edit-anexos-lista" style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px"></div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <button class="btn-rel-salvar" data-id="${id}" style="padding:5px 14px;background:#3498db;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:0.82rem;font-weight:600">Salvar</button>
                  <button class="btn-rel-cancelar" style="padding:5px 14px;background:#f7fafc;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;font-size:0.82rem">Cancelar</button>
                  <label style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;background:#f0f4ff;border:1px solid #c7d7ff;border-radius:7px;cursor:pointer;font-size:0.78rem;font-weight:600;color:#2563eb">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                    Anexar
                    <input class="rel-edit-file" type="file" accept="image/*,.pdf" multiple style="display:none">
                  </label>
                  <span class="rel-edit-file-status" style="font-size:0.75rem;color:#718096"></span>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:10px;margin-top:7px;flex-wrap:wrap" class="rel-view-footer">
                ${n.usuario ? `<span style="display:flex;align-items:center;gap:3px;font-size:0.74rem;color:#6b7280">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                  ${n.usuario}
                </span>` : ''}
                <span style="font-size:0.71rem;color:#9ca3af">${dataFmt}</span>
              </div>
            </div>
            <div style="display:flex;gap:4px;flex-shrink:0;padding-top:1px">
              <button class="btn-rel-editar" data-id="${id}" title="Editar" style="padding:5px 7px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;color:#4a5568;display:flex;align-items:center">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
              </button>
              <button class="btn-rel-excluir" data-id="${id}" title="Excluir" style="padding:5px 7px;background:#fff5f5;border:1px solid #fed7d7;border-radius:6px;cursor:pointer;color:#c53030;display:flex;align-items:center">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>`;
  }

  _relNotaCard(n, showEmpresa = false) {
    const data = n.atualizado_em || n.criado_em || '';
    const dataFmt = data ? (data.length > 10 ? data.slice(0, 16) : data) : '—';
    const anexosJson = JSON.stringify(n.anexos || []).replace(/"/g, '&quot;');
    return `
      <div class="rel-nota-card" data-nota-id="${n.id}" data-assunto="${(n.assunto||'').replace(/"/g,'&quot;')}" data-anexos="${anexosJson}" style="padding:12px 16px;border-bottom:1px solid #f0f4f8">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px">
          <div style="flex:1;min-width:0">
            <div class="rel-view-meta" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px">
              ${showEmpresa && n.empresa_nome ? `<span style="font-size:0.78rem;font-weight:700;color:#2b6cb0;background:#ebf8ff;padding:1px 8px;border-radius:10px">${n.empresa_nome}${n.empresa_codigo ? ` #${n.empresa_codigo}` : ''}</span>` : ''}
              ${n.assunto ? `<span class="rel-badge-assunto" style="font-size:0.75rem;font-weight:700;color:#744210;background:#fefcbf;border:1px solid #f6e05e;padding:1px 7px;border-radius:10px">📌 ${n.assunto}</span>` : ''}
              ${n.periodo ? `<span style="font-size:0.72rem;color:#718096;background:#f7fafc;border:1px solid #e2e8f0;padding:1px 7px;border-radius:10px">📅 ${n.periodo}</span>` : ''}
              ${n.usuario ? `<span style="font-size:0.72rem;color:#718096">por <strong>${n.usuario}</strong></span>` : ''}
              <span style="font-size:0.7rem;color:#a0aec0;margin-left:auto">${dataFmt}</span>
            </div>
            <div class="rel-nota-texto" style="font-size:0.87rem;color:#2d3748;line-height:1.5;white-space:pre-wrap">${n.texto || ''}</div>
            <div class="rel-view-anexos">${this._renderAnexosMini(n.anexos)}</div>
            <div class="rel-view-footer"></div>
            <!-- Formulário de edição (oculto) -->
            <div class="rel-edit-form" style="display:none;margin-top:8px">
              <input class="rel-edit-assunto" type="text" placeholder="Etiqueta (assunto)..."
                style="width:100%;padding:6px 10px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.83rem;box-sizing:border-box;margin-bottom:6px">
              <textarea class="rel-nota-edit" rows="3" style="width:100%;padding:8px 10px;border:1px solid #3498db;border-radius:6px;font-size:0.87rem;resize:vertical;font-family:inherit;box-sizing:border-box;margin-bottom:8px">${n.texto || ''}</textarea>
              <div class="rel-edit-anexos-lista" style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px"></div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <button class="btn-rel-salvar" data-id="${n.id}" style="padding:5px 14px;background:#3498db;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:0.82rem;font-weight:600">Salvar</button>
                <button class="btn-rel-cancelar" style="padding:5px 14px;background:#f7fafc;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;font-size:0.82rem">Cancelar</button>
                <label style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;background:#f0f4ff;border:1px solid #c7d7ff;border-radius:7px;cursor:pointer;font-size:0.78rem;font-weight:600;color:#2563eb">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
                  Anexar<input class="rel-edit-file" type="file" accept="image/*,.pdf" multiple style="display:none">
                </label>
                <span class="rel-edit-file-status" style="font-size:0.75rem;color:#718096"></span>
              </div>
            </div>
          </div>
          <div style="display:flex;gap:5px;flex-shrink:0">
            <button class="btn-rel-editar" data-id="${n.id}" title="Editar" style="padding:4px 9px;background:#f7fafc;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;font-size:0.8rem;color:#4a5568">✏️</button>
            <button class="btn-rel-excluir" data-id="${n.id}" title="Excluir" style="padding:4px 9px;background:#fff5f5;border:1px solid #fed7d7;border-radius:6px;cursor:pointer;font-size:0.8rem;color:#c53030">🗑️</button>
          </div>
        </div>
      </div>`;
  }

  _ligarEventosNotasRel(el) {
    const mostrarVisualizacao = (card) => {
      card.querySelector('.rel-view-meta')?.style.setProperty('display', 'flex');
      card.querySelector('.rel-nota-texto').style.display = '';
      card.querySelector('.rel-view-anexos').style.display = '';
      card.querySelector('.rel-view-footer').style.display = 'flex';
      card.querySelector('.rel-edit-form').style.display = 'none';
    };

    el.querySelectorAll('.btn-rel-editar').forEach(btn => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.rel-nota-card');
        const assunto = card.dataset.assunto || '';
        let savedAnexos = [];
        try { savedAnexos = JSON.parse(card.dataset.anexos || '[]'); } catch {}
        let pendingAnexos = [];

        // Oculta visualização, mostra form
        card.querySelector('.rel-view-meta').style.display = 'none';
        card.querySelector('.rel-nota-texto').style.display = 'none';
        card.querySelector('.rel-view-anexos').style.display = 'none';
        card.querySelector('.rel-view-footer').style.display = 'none';
        const form = card.querySelector('.rel-edit-form');
        form.style.display = '';

        // Preenche campos
        const assuntoInput = form.querySelector('.rel-edit-assunto');
        assuntoInput.value = assunto;
        form.querySelector('.rel-nota-edit').value = card.querySelector('.rel-nota-texto').textContent;
        form.querySelector('.rel-nota-edit').focus();

        // Renderiza anexos salvos
        const renderSaved = () => {
          const lista = form.querySelector('.rel-edit-anexos-lista');
          lista.innerHTML = savedAnexos.map((a, i) =>
            `<span class="rel-saved-tag" style="display:inline-flex;align-items:center;gap:4px;background:#f7fafc;border:1px solid #e2e8f0;border-radius:6px;padding:2px 8px;font-size:0.74rem">
              ${a.nome || 'Arquivo'}
              <button class="btn-rm-saved" data-i="${i}" style="background:none;border:none;color:#fc8181;cursor:pointer;font-size:1rem;padding:0;line-height:1">×</button>
            </span>`
          ).join('');
          lista.querySelectorAll('.btn-rm-saved').forEach(b =>
            b.addEventListener('click', () => { savedAnexos.splice(parseInt(b.dataset.i), 1); renderSaved(); })
          );
        };
        renderSaved();

        // Input de arquivo
        const fileInput = form.querySelector('.rel-edit-file');
        fileInput.value = '';
        const statusEl = form.querySelector('.rel-edit-file-status');
        fileInput.onchange = (e) => {
          Array.from(e.target.files).forEach(f => pendingAnexos.push(f));
          e.target.value = '';
          statusEl.textContent = pendingAnexos.length ? `${pendingAnexos.length} arquivo(s) pendente(s)` : '';
        };

        // Guarda estado para o save handler
        card._rldSaved   = () => savedAnexos;
        card._rldPending = () => pendingAnexos;
      });
    });

    el.querySelectorAll('.btn-rel-cancelar').forEach(btn => {
      btn.addEventListener('click', () => mostrarVisualizacao(btn.closest('.rel-nota-card')));
    });

    el.querySelectorAll('.btn-rel-salvar').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id   = parseInt(btn.dataset.id);
        const card = btn.closest('.rel-nota-card');
        const form = card.querySelector('.rel-edit-form');
        const novoTexto   = form.querySelector('.rel-nota-edit').value.trim();
        const novoAssunto = form.querySelector('.rel-edit-assunto').value.trim();
        if (!novoTexto) { alert('O texto não pode ficar vazio.'); return; }

        const statusEl = form.querySelector('.rel-edit-file-status');
        const orig = statusEl.textContent;
        statusEl.textContent = 'Salvando...';
        btn.disabled = true;

        try {
          const saved   = card._rldSaved?.() || [];
          const pending = card._rldPending?.() || [];
          const novos   = await this._uploadPendentes(pending, `nota_rel_${id}`);
          const anexosFinal = [...saved, ...novos];

          await this.api('/api/notas', { method: 'PUT', body: JSON.stringify({
            id, texto: novoTexto, assunto: novoAssunto, usuario: this.usuario, anexos: anexosFinal
          })});

          // Atualiza data-* e visual do card
          card.dataset.assunto = novoAssunto;
          card.dataset.anexos  = JSON.stringify(anexosFinal);
          card.querySelector('.rel-nota-texto').textContent = novoTexto;
          const badgeEl = card.querySelector('.rel-badge-assunto');
          if (badgeEl) badgeEl.childNodes[badgeEl.childNodes.length - 1].textContent = novoAssunto || '';
          card.querySelector('.rel-view-anexos').innerHTML = this._renderAnexosMini(anexosFinal);

          if (this._relatorioNotas) {
            const n = this._relatorioNotas.find(n => n.id === id);
            if (n) { n.texto = novoTexto; n.assunto = novoAssunto; n.anexos = anexosFinal; }
          }
          mostrarVisualizacao(card);
        } catch (e) {
          statusEl.textContent = orig;
          alert('Erro ao salvar: ' + e.message);
        } finally { btn.disabled = false; }
      });
    });

    el.querySelectorAll('.btn-rel-excluir').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Excluir esta anotação?')) return;
        const id = parseInt(btn.dataset.id);
        try {
          await this.api(`/api/notas?id=${id}`, { method: 'DELETE' });
          if (this._relatorioNotas) this._relatorioNotas = this._relatorioNotas.filter(n => n.id !== id);
          btn.closest('.rel-nota-card').remove();
        } catch (e) { alert('Erro ao excluir: ' + e.message); }
      });
    });
  }

  // ── Histórico de Atividades (Relatório) ───────────────────────────────────
  async _carregarHistorico() {
    const el = document.getElementById('rel-lista');
    if (!el) return;
    el.innerHTML = '<div class="loading"></div>';
    try {
      this._historicoRel = await this.api('/api/relatorio/historico');

      const periodos = [...new Set(this._historicoRel.map(h => h.periodo).filter(Boolean))].sort((a, b) => {
        const [ma, aa] = a.split('/').map(Number);
        const [mb, ab] = b.split('/').map(Number);
        return (ab - aa) || (mb - ma);
      });
      this._renderHistPeriodoDropdown(periodos);

      const usuarioSel = document.getElementById('hist-usuario');
      if (usuarioSel) {
        const usuarios = [...new Set(this._historicoRel.map(h => h.usuario).filter(Boolean))].sort();
        usuarioSel.innerHTML = '<option value="">Todos os usuários</option>' + usuarios.map(u => `<option value="${u}">${u}</option>`).join('');
      }
      this._filtrarHistorico();
    } catch (e) {
      el.innerHTML = `<div style="color:#c53030;padding:20px;text-align:center">Erro ao carregar histórico: ${e.message}</div>`;
    }
  }

  _filtrarHistorico() {
    if (!this._historicoRel) return;
    const q       = (document.getElementById('hist-search')?.value || '').toLowerCase();
    const periodo = this._histPeriodo || '';
    const usuario = document.getElementById('hist-usuario')?.value || '';
    const status  = document.getElementById('hist-status')?.value  || '';
    let lista = this._historicoRel;
    if (q)       lista = lista.filter(h => (h.empresa_nome || '').toLowerCase().includes(q) || (h.empresa_codigo || '').toLowerCase().includes(q) || (h.atividade_nome || '').toLowerCase().includes(q));
    if (periodo) lista = lista.filter(h => h.periodo === periodo);
    if (usuario) lista = lista.filter(h => h.usuario === usuario);
    if (status)  lista = lista.filter(h => h.status === status);
    this._renderHistoricoLista(lista);
  }

  _renderHistoricoLista(lista) {
    const el = document.getElementById('rel-lista');
    if (!el) return;

    const summaryEl = document.getElementById('hist-summary');
    if (summaryEl) {
      const totalEmpresas = new Set(lista.map(h => h.empresa_id)).size;
      const totalOk = lista.filter(h => h.status === 'OK').length;
      summaryEl.innerHTML = lista.length
        ? `<span style="font-weight:600;color:#4a5568">${lista.length} registro${lista.length !== 1 ? 's' : ''}</span> · <span style="color:#27ae60;font-weight:600">${totalOk} OK</span> · <span style="font-weight:600">${totalEmpresas} empresa${totalEmpresas !== 1 ? 's' : ''}</span>`
        : '';
    }

    if (!lista.length) {
      el.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:40px;font-size:0.9rem">Nenhum registro encontrado</div>';
      return;
    }

    // Agrupa itens por empresa
    const empresaMap = {};
    lista.forEach(h => {
      if (!empresaMap[h.empresa_id]) empresaMap[h.empresa_id] = {
        id: h.empresa_id, nome: h.empresa_nome || '—',
        codigo: h.empresa_codigo || '', matrizId: h.empresa_matriz_id || null, itens: []
      };
      empresaMap[h.empresa_id].itens.push(h);
    });

    const empIds = new Set(Object.keys(empresaMap).map(Number));

    // Decide quais filiais ficam agrupadas sob a matriz
    const blocos = {};
    const filiaisAgrupadas = new Set();

    Object.values(empresaMap).forEach(emp => {
      if (emp.matrizId && empIds.has(emp.matrizId)) {
        if (!blocos[emp.matrizId]) blocos[emp.matrizId] = { ...empresaMap[emp.matrizId], filiais: {} };
        blocos[emp.matrizId].filiais[emp.id] = emp;
        filiaisAgrupadas.add(emp.id);
      }
    });
    Object.values(empresaMap).forEach(emp => {
      if (!filiaisAgrupadas.has(emp.id) && !blocos[emp.id]) blocos[emp.id] = { ...emp, filiais: {} };
    });

    const sorted = Object.values(blocos).sort((a, b) => a.nome.localeCompare(b.nome));

    el.innerHTML = sorted.map(emp => {
      const temFiliais = Object.keys(emp.filiais).length > 0;
      const totalEmp   = emp.itens.length + Object.values(emp.filiais).reduce((s, f) => s + f.itens.length, 0);
      const filiaisOrdenadas = Object.values(emp.filiais).sort((a, b) => a.nome.localeCompare(b.nome));
      return `
        <div class="card rel-empresa-grupo" style="padding:0;overflow:hidden;margin-bottom:2px">
          <div class="rel-empresa-header" style="display:flex;align-items:center;justify-content:space-between;padding:11px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;cursor:pointer;user-select:none">
            <div style="display:flex;align-items:center;gap:10px">
              <span style="font-size:0.88rem;font-weight:700;color:#2d3748">${emp.nome}</span>
              ${emp.codigo ? `<span style="font-size:0.72rem;color:#718096;background:#edf2f7;padding:1px 7px;border-radius:8px">#${emp.codigo}</span>` : ''}
              <span style="font-size:0.72rem;color:#a0aec0">${totalEmp} registro${totalEmp !== 1 ? 's' : ''}${temFiliais ? ` · ${filiaisOrdenadas.length} filial${filiaisOrdenadas.length !== 1 ? 'is' : ''}` : ''}</span>
            </div>
            <span class="rel-grupo-chevron" style="color:#a0aec0;font-size:0.72rem">▶</span>
          </div>
          <div class="rel-grupo-body" style="display:none">
            ${emp.itens.length ? `
              ${temFiliais ? `<div style="padding:6px 16px;font-size:0.7rem;font-weight:700;text-transform:uppercase;color:#718096;letter-spacing:.04em;background:#fafbfc;border-bottom:1px solid #edf2f7">📋 Matriz</div>` : ''}
              ${this._renderHistTabela(emp.itens)}
            ` : ''}
            ${temFiliais ? filiaisOrdenadas.map(f => `
              <div>
                <div class="rel-filial-header" style="display:flex;align-items:center;gap:8px;padding:8px 16px;background:#f0f4ff;border-top:1px solid #e2e8f0;cursor:pointer;user-select:none">
                  <span class="rel-filial-chevron" style="color:#a0aec0;font-size:0.68rem">▶</span>
                  <span style="font-size:0.8rem;font-weight:600;color:#3b4a6b">${f.nome}</span>
                  ${f.codigo ? `<span style="font-size:0.68rem;color:#718096;background:#e8eaf6;padding:1px 6px;border-radius:6px">#${f.codigo}</span>` : ''}
                  <span style="font-size:0.68rem;color:#a0aec0">${f.itens.length} registro${f.itens.length !== 1 ? 's' : ''}</span>
                </div>
                <div class="rel-filial-body" style="display:none">
                  ${this._renderHistTabela(f.itens)}
                </div>
              </div>`).join('') : ''}
          </div>
        </div>`;
    }).join('');

    el.querySelectorAll('.rel-empresa-header').forEach(h => {
      h.addEventListener('click', () => {
        const body = h.nextElementSibling;
        const chevron = h.querySelector('.rel-grupo-chevron');
        const aberto = body.style.display !== 'none';
        body.style.display = aberto ? 'none' : '';
        chevron.textContent = aberto ? '▶' : '▼';
      });
    });
    el.querySelectorAll('.rel-filial-header').forEach(h => {
      h.addEventListener('click', () => {
        const body = h.nextElementSibling;
        const chevron = h.querySelector('.rel-filial-chevron');
        const aberto = body.style.display !== 'none';
        body.style.display = aberto ? 'none' : '';
        chevron.textContent = aberto ? '▶' : '▼';
      });
    });
  }

  _renderHistTabela(itens) {
    return `
      <table style="width:100%;border-collapse:collapse;font-size:0.8rem">
        <thead>
          <tr style="background:#f8fafc;color:#718096;font-size:0.72rem;text-transform:uppercase;letter-spacing:.04em">
            <th style="padding:6px 14px;text-align:left;border-bottom:1px solid #e2e8f0">Atividade</th>
            <th style="padding:6px 10px;text-align:center;border-bottom:1px solid #e2e8f0">Período</th>
            <th style="padding:6px 10px;text-align:center;border-bottom:1px solid #e2e8f0">Status</th>
            <th style="padding:6px 10px;text-align:left;border-bottom:1px solid #e2e8f0">Usuário</th>
            <th style="padding:6px 10px;text-align:left;border-bottom:1px solid #e2e8f0">Data</th>
            <th style="padding:6px 10px;text-align:left;border-bottom:1px solid #e2e8f0">Obs. / Anexos</th>
          </tr>
        </thead>
        <tbody>
          ${itens.map((h, i) => {
            const statusColor = h.status === 'OK' ? '#27ae60' : h.status === 'Não Aplicável' ? '#c53030' : '#718096';
            const statusBg    = h.status === 'OK' ? '#f0fff4' : h.status === 'Não Aplicável' ? '#fff5f5' : '#f7fafc';
            const statusBd    = h.status === 'OK' ? '#9ae6b4' : h.status === 'Não Aplicável' ? '#feb2b2' : '#e2e8f0';
            const dataFmt     = this._formatarDataHistorico(h.data);
            const anexosHtml  = Array.isArray(h.anexos) && h.anexos.length
              ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:${h.observacao ? '4px' : '0'}">
                  ${h.anexos.map(a => {
                    const isImg = (a.tipo || '').startsWith('image/');
                    return isImg
                      ? `<a href="${a.url}" target="_blank" rel="noopener" style="display:block;border-radius:4px;overflow:hidden;border:1px solid #e2e8f0"><img src="${a.url}" style="width:40px;height:40px;object-fit:cover;display:block" title="${a.nome || 'imagem'}"></a>`
                      : `<a href="${a.url}" target="_blank" rel="noopener" style="font-size:0.72rem;color:#3498db;background:#ebf8ff;padding:2px 7px;border-radius:5px;white-space:nowrap;max-width:120px;overflow:hidden;text-overflow:ellipsis;display:inline-block">📎 ${a.nome || 'Arquivo'}</a>`;
                  }).join('')}
                </div>`
              : '';
            return `<tr style="background:${i % 2 === 0 ? '#fff' : '#fafbfc'}">
              <td style="padding:7px 14px;color:#2d3748">
                ${h.atividade_grupo ? `<span style="font-size:0.68rem;color:#a0aec0;margin-right:4px">[${h.atividade_grupo}]</span>` : ''}
                ${h.atividade_nome || '—'}
              </td>
              <td style="padding:7px 10px;text-align:center;color:#718096">${h.periodo || '—'}</td>
              <td style="padding:7px 10px;text-align:center">
                <span style="font-size:0.72rem;font-weight:700;color:${statusColor};background:${statusBg};border:1px solid ${statusBd};padding:2px 8px;border-radius:8px">${h.status}</span>
              </td>
              <td style="padding:7px 10px;color:#718096">${h.usuario || '—'}</td>
              <td style="padding:7px 10px;color:#a0aec0;white-space:nowrap">${dataFmt}</td>
              <td style="padding:7px 10px;color:#718096;max-width:220px;word-break:break-word">
                ${h.observacao ? `<span>${h.observacao}</span>` : ''}
                ${anexosHtml}
              </td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
  }

  _renderHistPeriodoDropdown(periodos) {
    const anosEl = document.getElementById('hist-periodo-anos');
    if (!anosEl) return;

    if (!this._histPeriodo) this._histPeriodo = '';
    if (!this._histAnoAtivo) this._histAnoAtivo = null;

    const porAno = {};
    periodos.forEach(p => {
      const ano = p.split('/')[1];
      if (!porAno[ano]) porAno[ano] = [];
      porAno[ano].push(p);
    });

    const anos = Object.keys(porAno).sort((a, b) => b - a);
    if (anos.length && !this._histAnoAtivo) this._histAnoAtivo = anos[0];

    anosEl.innerHTML = anos.map(ano => `
      <div>
        <div class="hist-ano-header" data-ano="${ano}"
          style="padding:6px 14px;font-size:0.78rem;font-weight:700;color:#2d3748;cursor:pointer;display:flex;align-items:center;justify-content:space-between;background:#f8fafc;border-top:1px solid #edf2f7">
          <span>${ano}</span>
          <span style="color:#a0aec0;font-size:0.7rem">${this._histAnoAtivo == ano ? '▼' : '▶'}</span>
        </div>
        <div class="hist-ano-meses" data-ano="${ano}" style="display:${this._histAnoAtivo == ano ? '' : 'none'}">
          ${porAno[ano].map(p => `
            <div class="hist-per-item" data-value="${p}"
              style="padding:6px 22px;font-size:0.83rem;cursor:pointer;color:${this._histPeriodo === p ? '#3498db' : '#4a5568'};font-weight:${this._histPeriodo === p ? '700' : '400'};background:${this._histPeriodo === p ? '#ebf8ff' : 'transparent'}">
              ${p}
            </div>`).join('')}
        </div>
      </div>`).join('');

    anosEl.querySelectorAll('.hist-ano-header').forEach(h => {
      h.addEventListener('click', e => {
        e.stopPropagation();
        const ano = h.dataset.ano;
        this._histAnoAtivo = this._histAnoAtivo == ano ? null : ano;
        this._renderHistPeriodoDropdown(periodos);
      });
    });

    const itemTodos = document.querySelector('#hist-periodo-dropdown .hist-per-item[data-value=""]');
    if (itemTodos) {
      itemTodos.style.color = this._histPeriodo === '' ? '#3498db' : '#4a5568';
      itemTodos.style.fontWeight = this._histPeriodo === '' ? '700' : '400';
      itemTodos.style.background = this._histPeriodo === '' ? '#ebf8ff' : 'transparent';
      itemTodos.onclick = e => {
        e.stopPropagation();
        this._histPeriodo = '';
        document.getElementById('hist-periodo-label').textContent = 'Todos os períodos';
        document.getElementById('hist-periodo-dropdown').style.display = 'none';
        this._renderHistPeriodoDropdown(periodos);
        this._filtrarHistorico();
      };
    }

    anosEl.querySelectorAll('.hist-per-item[data-value]').forEach(item => {
      if (!item.dataset.value) return;
      item.addEventListener('click', e => {
        e.stopPropagation();
        this._histPeriodo = item.dataset.value;
        document.getElementById('hist-periodo-label').textContent = item.dataset.value;
        document.getElementById('hist-periodo-dropdown').style.display = 'none';
        this._renderHistPeriodoDropdown(periodos);
        this._filtrarHistorico();
      });
    });
  }

  _formatarDataHistorico(data) {
    if (!data) return '—';
    if (data.includes('T') || data.match(/^\d{4}-\d{2}-\d{2}/)) {
      try {
        const d = new Date(data);
        return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      } catch {}
    }
    return data;
  }

  // ── Mensagens & Emails ───────────────────────────────────────────────────

  _renderMensagensShell() {
    return `
      <div class="card" style="margin-bottom:0">
        <div style="display:flex;gap:8px;margin-bottom:20px;flex-wrap:wrap">
          <button class="msg-subtab-btn active" data-subtab="templates" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #3498db;background:#3498db;color:#fff;font-weight:600;cursor:pointer;font-size:0.85rem">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
            Templates
          </button>
          <button class="msg-subtab-btn" data-subtab="agendar" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #e2e8f0;background:#fff;color:#4a5568;font-weight:600;cursor:pointer;font-size:0.85rem">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            Agendar Email
          </button>
          <button class="msg-subtab-btn" data-subtab="historico" style="display:flex;align-items:center;gap:6px;padding:7px 16px;border-radius:8px;border:1.5px solid #e2e8f0;background:#fff;color:#4a5568;font-weight:600;cursor:pointer;font-size:0.85rem">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            Histórico
          </button>
        </div>

        <!-- SubAba: Templates -->
        <div id="msg-sub-templates">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
            <h3 style="margin:0;font-size:1rem;color:#2d3748">Meus Templates de Email</h3>
            <button id="btn-novo-template" style="padding:7px 14px;background:#3498db;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:600;font-size:0.85rem">+ Novo Template</button>
          </div>
          <div id="msg-templates-list">
            <div style="text-align:center;color:#a0aec0;padding:30px;font-size:0.9rem">Carregando...</div>
          </div>
        </div>

        <!-- SubAba: Agendar -->
        <div id="msg-sub-agendar" style="display:none">
          <h3 style="margin:0 0 16px;font-size:1rem;color:#2d3748">Agendar Envio de Email</h3>
          <form id="form-agendar-email" style="display:flex;flex-direction:column;gap:12px;max-width:520px">
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Template <span style="color:#718096;font-weight:400">(opcional — ou escreva o email abaixo)</span></label>
              <select id="msg-select-template" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem">
                <option value="">Sem template — escrever manualmente</option>
              </select>
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Assunto</label>
              <input type="text" id="msg-assunto" required placeholder="Assunto do email" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Mensagem</label>
              <textarea id="msg-corpo" required rows="6" placeholder="Escreva a mensagem aqui..." style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box;resize:vertical;font-family:inherit"></textarea>
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Empresa <span style="color:#718096;font-weight:400">(opcional — só pra organizar o histórico, não envia nada pra ela)</span></label>
              <select id="msg-select-empresa" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem">
                <option value="">Nenhuma (envio avulso / teste)</option>
              </select>
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Email Destino</label>
              <input type="email" id="msg-email-destino" autocomplete="off" required placeholder="cliente@empresa.com.br" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <label class="toggle-ativo">
                <input id="msg-enviar-agora" type="checkbox">
                <span class="toggle-slider"></span>
              </label>
              <span style="font-size:0.88rem;color:#4a5568">Enviar agora
                <span style="color:#718096;font-size:0.78rem">(sem esperar a data agendada)</span></span>
            </div>
            <div id="msg-data-wrap">
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Data e Hora de Envio</label>
              <input type="datetime-local" id="msg-data-agendada" required style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Anexos <span style="color:#718096;font-weight:400">(PDF, planilhas, imagens...)</span></label>
              <input type="file" id="msg-anexos-input" multiple style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.85rem;box-sizing:border-box">
              <div id="msg-anexos-preview" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;min-height:0"></div>
            </div>
            <div id="msg-variaveis-container" style="display:none">
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:6px">Variáveis do Template</label>
              <div id="msg-variaveis-fields" style="display:flex;flex-direction:column;gap:8px"></div>
            </div>
            <div id="msg-preview-box" style="display:none;border:1px solid #e2e8f0;border-radius:8px;padding:14px;background:#f8fafc;margin-top:4px">
              <div style="font-size:0.8rem;font-weight:700;color:#718096;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px">Preview</div>
              <div style="font-size:0.85rem;color:#4a5568;margin-bottom:6px"><strong>Assunto:</strong> <span id="msg-preview-assunto"></span></div>
              <div id="msg-preview-corpo" style="font-size:0.85rem;color:#4a5568;border-top:1px solid #e2e8f0;padding-top:8px;margin-top:6px"></div>
            </div>
            <button type="submit" id="btn-agendar-email-submit" style="display:flex;align-items:center;gap:7px;padding:10px 20px;background:#27ae60;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:700;font-size:0.92rem;align-self:flex-start">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
              <span id="btn-agendar-email-txt">Agendar Email</span>
            </button>
          </form>
        </div>

        <!-- SubAba: Histórico -->
        <div id="msg-sub-historico" style="display:none">
          <h3 style="margin:0 0 14px;font-size:1rem;color:#2d3748">Histórico de Emails</h3>
          <div id="msg-historico-list">
            <div style="text-align:center;color:#a0aec0;padding:30px;font-size:0.9rem">Carregando...</div>
          </div>
        </div>
      </div>

      <!-- Modal Template -->
      <div id="msg-modal-template" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:1000;display:flex;align-items:center;justify-content:center">
        <div style="background:#fff;border-radius:14px;padding:28px;width:min(600px,96vw);max-height:90vh;overflow-y:auto;box-shadow:0 8px 40px rgba(0,0,0,0.2)">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px">
            <h3 style="margin:0;font-size:1.05rem;color:#2d3748" id="msg-modal-titulo">Novo Template</h3>
            <button id="msg-modal-fechar" style="background:none;border:none;font-size:1.4rem;cursor:pointer;color:#718096">×</button>
          </div>
          <form id="form-template" style="display:flex;flex-direction:column;gap:12px">
            <input type="hidden" id="template-edit-id">
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Nome do Template</label>
              <input type="text" id="template-nome" required placeholder="Ex: Cobrança de Documentos" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Assunto do Email</label>
              <input type="text" id="template-assunto" required placeholder="Ex: Falta de documentos - {empresa_nome}" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Corpo do Email (HTML ou texto)</label>
              <textarea id="template-corpo" required rows="8" placeholder="Prezado cliente,&#10;&#10;Notificamos que faltam documentos para o mês de {mes_ano}.&#10;..." style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box;resize:vertical;font-family:inherit"></textarea>
            </div>
            <div>
              <label style="display:block;font-size:0.82rem;font-weight:600;color:#4a5568;margin-bottom:4px">Variáveis disponíveis <span style="font-weight:400;color:#a0aec0">(separadas por vírgula)</span></label>
              <input type="text" id="template-variaveis" placeholder="empresa_nome, mes_ano, protocolo" style="width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.88rem;box-sizing:border-box">
              <div style="font-size:0.75rem;color:#a0aec0;margin-top:4px">Use <code style="background:#f1f5f9;padding:1px 4px;border-radius:3px">{variavel}</code> no assunto e corpo para substituição automática.</div>
            </div>
            <div style="display:flex;gap:10px;margin-top:4px">
              <button type="submit" style="padding:9px 20px;background:#3498db;color:#fff;border:none;border-radius:8px;cursor:pointer;font-weight:700;font-size:0.9rem">Salvar Template</button>
              <button type="button" id="msg-modal-cancelar" style="padding:9px 16px;background:#f7fafc;border:1px solid #e2e8f0;border-radius:8px;cursor:pointer;color:#4a5568;font-size:0.9rem">Cancelar</button>
            </div>
          </form>
        </div>
      </div>`;
  }

  _configurarEventosMensagens() {
    this._msgAnexosPendentes = [];
    this._msgAnexosSalvos = [];

    // Enviar agora: dispensa a data agendada
    const dataInput = document.getElementById('msg-data-agendada');
    const dataWrap  = document.getElementById('msg-data-wrap');
    const btnTxt    = document.getElementById('btn-agendar-email-txt');
    document.getElementById('msg-enviar-agora')?.addEventListener('change', e => {
      const agora = e.target.checked;
      dataWrap.style.display = agora ? 'none' : '';
      dataInput.required = !agora;
      btnTxt.textContent = agora ? 'Enviar Agora' : 'Agendar Email';
    });

    // Anexos
    const renderMsgAnexos = () => this._renderAnexosPreview('msg-anexos-preview', this._msgAnexosSalvos, this._msgAnexosPendentes,
      (i) => { this._msgAnexosPendentes.splice(i, 1); renderMsgAnexos(); },
      (i) => { this._msgAnexosSalvos.splice(i, 1); renderMsgAnexos(); });
    document.getElementById('msg-anexos-input')?.addEventListener('change', e => {
      this._msgAnexosPendentes.push(...e.target.files);
      e.target.value = '';
      renderMsgAnexos();
    });

    // SubAbas
    document.querySelectorAll('.msg-subtab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.msg-subtab-btn').forEach(b => {
          b.style.background = '#fff'; b.style.color = '#4a5568'; b.style.borderColor = '#e2e8f0';
        });
        btn.style.background = '#3498db'; btn.style.color = '#fff'; btn.style.borderColor = '#3498db';
        document.getElementById('msg-sub-templates').style.display = 'none';
        document.getElementById('msg-sub-agendar').style.display = 'none';
        document.getElementById('msg-sub-historico').style.display = 'none';
        document.getElementById(`msg-sub-${btn.dataset.subtab}`).style.display = 'block';
      });
    });

    // Modal template: abrir
    document.getElementById('btn-novo-template').addEventListener('click', () => {
      document.getElementById('template-edit-id').value = '';
      document.getElementById('form-template').reset();
      document.getElementById('msg-modal-titulo').textContent = 'Novo Template';
      document.getElementById('msg-modal-template').style.display = 'flex';
    });

    // Modal template: fechar
    ['msg-modal-fechar', 'msg-modal-cancelar'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', () => {
        document.getElementById('msg-modal-template').style.display = 'none';
      });
    });

    // Salvar template
    document.getElementById('form-template').addEventListener('submit', async (e) => {
      e.preventDefault();
      const editId = document.getElementById('template-edit-id').value;
      const vars = document.getElementById('template-variaveis').value
        .split(',').map(v => v.trim()).filter(Boolean);
      const payload = {
        nome_template: document.getElementById('template-nome').value.trim(),
        assunto: document.getElementById('template-assunto').value.trim(),
        corpo_html: document.getElementById('template-corpo').value.trim(),
        variaveis_disponiveis: vars
      };
      try {
        if (editId) {
          await this.api(`/api/templates-email/${editId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        } else {
          await this.api('/api/templates-email', { method: 'POST', body: JSON.stringify(payload) });
        }
        document.getElementById('msg-modal-template').style.display = 'none';
        await this._carregarTemplates();
        this._atualizarSelectTemplates();
      } catch (err) { alert('Erro ao salvar template: ' + err.message); }
    });

    // Carrega empresas no select de agendamento
    this._carregarEmpresasSelect();

    // Ao trocar template, atualiza variáveis e preview
    document.getElementById('msg-select-template').addEventListener('change', () => this._atualizarCamposVariaveis());

    // Preview dinâmico ao digitar assunto, mensagem ou variáveis
    document.getElementById('msg-variaveis-fields').addEventListener('input', () => this._atualizarPreview());
    document.getElementById('msg-email-destino').addEventListener('input', () => this._atualizarPreview());
    document.getElementById('msg-assunto').addEventListener('input', () => this._atualizarPreview());
    document.getElementById('msg-corpo').addEventListener('input', () => this._atualizarPreview());

    // Agendar email
    document.getElementById('form-agendar-email').addEventListener('submit', async (e) => {
      e.preventDefault();
      const templateId = document.getElementById('msg-select-template').value;
      const empresaId = document.getElementById('msg-select-empresa').value;
      const emailDestino = document.getElementById('msg-email-destino').value;
      const assunto = document.getElementById('msg-assunto').value.trim();
      const corpoHtml = document.getElementById('msg-corpo').value.trim();
      const enviarAgora = document.getElementById('msg-enviar-agora').checked;
      const dataAgendada = document.getElementById('msg-data-agendada').value;
      const variaveis = this._coletarVariaveis();
      if (!emailDestino || !assunto || !corpoHtml || (!enviarAgora && !dataAgendada))
        return alert('Preencha todos os campos obrigatórios.');
      const btn = document.getElementById('btn-agendar-email-submit');
      btn.disabled = true;
      try {
        const novosAnexos = await this._uploadPendentes(this._msgAnexosPendentes, 'emails');
        const anexos = [...this._msgAnexosSalvos, ...novosAnexos];
        const dataFinal = enviarAgora ? new Date().toISOString() : new Date(dataAgendada).toISOString();
        const resultado = await this.api('/api/agendar-email', {
          method: 'POST',
          body: JSON.stringify({ template_id: templateId ? parseInt(templateId) : null, empresa_id: empresaId ? parseInt(empresaId) : null, email_destino: emailDestino, assunto, corpo_html: corpoHtml, data_agendada: dataFinal, variaveis, anexos, enviar_agora: enviarAgora })
        });
        if (enviarAgora) {
          alert(resultado.sucesso ? 'Email enviado com sucesso!' : `Falha ao enviar: ${resultado.erro_envio || 'erro desconhecido'}`);
        } else {
          alert('Email agendado com sucesso!');
        }
        document.getElementById('form-agendar-email').reset();
        document.getElementById('msg-data-wrap').style.display = '';
        document.getElementById('btn-agendar-email-txt').textContent = 'Agendar Email';
        document.getElementById('msg-variaveis-container').style.display = 'none';
        document.getElementById('msg-preview-box').style.display = 'none';
        this._msgAnexosPendentes = [];
        this._msgAnexosSalvos = [];
        renderMsgAnexos();
        await this._carregarHistoricoEmails();
      } catch (err) { alert('Erro ao agendar: ' + err.message); }
      finally { btn.disabled = false; }
    });
  }

  async _carregarTemplates() {
    this._templates = [];
    try {
      this._templates = await this.api('/api/templates-email');
    } catch {}
    const el = document.getElementById('msg-templates-list');
    if (!el) return;
    if (!this._templates.length) {
      el.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:30px;font-size:0.9rem">Nenhum template cadastrado ainda. Clique em "Novo Template" para começar.</div>';
      return;
    }
    el.innerHTML = this._templates.map(t => `
      <div style="border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;margin-bottom:10px;background:#fff;display:flex;justify-content:space-between;align-items:flex-start;gap:12px">
        <div style="flex:1;min-width:0">
          <div style="font-weight:700;color:#2d3748;font-size:0.95rem;margin-bottom:3px">${t.nome_template}</div>
          <div style="font-size:0.82rem;color:#718096;margin-bottom:4px"><strong>Assunto:</strong> ${t.assunto}</div>
          ${t.variaveis_disponiveis && t.variaveis_disponiveis.length ? `<div style="font-size:0.75rem;color:#a0aec0">Variáveis: {${t.variaveis_disponiveis.join('}, {')}}</div>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button onclick="App._editarTemplate(${t.id})" style="padding:5px 10px;background:#f0f4ff;color:#3498db;border:1px solid #c3dafe;border-radius:6px;cursor:pointer;font-size:0.8rem;font-weight:600">✏️ Editar</button>
          <button onclick="App._deletarTemplate(${t.id})" style="padding:5px 10px;background:#fff5f5;color:#e53e3e;border:1px solid #fed7d7;border-radius:6px;cursor:pointer;font-size:0.8rem;font-weight:600">🗑️</button>
        </div>
      </div>`).join('');
    this._atualizarSelectTemplates();
  }

  _atualizarSelectTemplates() {
    const sel = document.getElementById('msg-select-template');
    if (!sel) return;
    sel.innerHTML = '<option value="">Selecione um template...</option>' +
      (this._templates || []).map(t => `<option value="${t.id}">${t.nome_template}</option>`).join('');
  }

  async _editarTemplate(id) {
    const t = (this._templates || []).find(x => x.id === id);
    if (!t) return;
    document.getElementById('template-edit-id').value = id;
    document.getElementById('template-nome').value = t.nome_template;
    document.getElementById('template-assunto').value = t.assunto;
    document.getElementById('template-corpo').value = t.corpo_html;
    document.getElementById('template-variaveis').value = (t.variaveis_disponiveis || []).join(', ');
    document.getElementById('msg-modal-titulo').textContent = 'Editar Template';
    document.getElementById('msg-modal-template').style.display = 'flex';
  }

  async _deletarTemplate(id) {
    if (!confirm('Excluir este template?')) return;
    try {
      await this.api(`/api/templates-email/${id}`, { method: 'DELETE' });
      await this._carregarTemplates();
    } catch (err) { alert('Erro ao excluir: ' + err.message); }
  }

  async _carregarEmpresasSelect() {
    try {
      const emps = await this.api('/api/empresas');
      const sel = document.getElementById('msg-select-empresa');
      if (!sel) return;
      sel.innerHTML = '<option value="">Selecione uma empresa...</option>' +
        emps.map(e => `<option value="${e.id}">${e.nome}</option>`).join('');
    } catch {}
  }

  _atualizarCamposVariaveis() {
    const templateId = document.getElementById('msg-select-template').value;
    const template = (this._templates || []).find(t => t.id == templateId);
    const container = document.getElementById('msg-variaveis-container');
    const fields = document.getElementById('msg-variaveis-fields');
    if (template) {
      document.getElementById('msg-assunto').value = template.assunto;
      document.getElementById('msg-corpo').value = template.corpo_html;
    }
    if (!template || !template.variaveis_disponiveis || !template.variaveis_disponiveis.length) {
      container.style.display = 'none';
      this._atualizarPreview();
      return;
    }
    container.style.display = 'block';
    fields.innerHTML = template.variaveis_disponiveis.map(v => `
      <div style="display:flex;align-items:center;gap:8px">
        <label style="font-size:0.82rem;color:#4a5568;width:140px;flex-shrink:0">{${v}}</label>
        <input type="text" data-var="${v}" placeholder="Valor para ${v}" style="flex:1;padding:6px 9px;border:1px solid #e2e8f0;border-radius:6px;font-size:0.85rem">
      </div>`).join('');
    fields.querySelectorAll('input').forEach(inp => inp.addEventListener('input', () => this._atualizarPreview()));
    this._atualizarPreview();
  }

  _coletarVariaveis() {
    const vars = {};
    document.querySelectorAll('#msg-variaveis-fields input[data-var]').forEach(inp => {
      if (inp.value.trim()) vars[inp.dataset.var] = inp.value.trim();
    });
    return vars;
  }

  _atualizarPreview() {
    const assunto = document.getElementById('msg-assunto')?.value || '';
    const corpo   = document.getElementById('msg-corpo')?.value || '';
    const box = document.getElementById('msg-preview-box');
    if (!assunto && !corpo) { box.style.display = 'none'; return; }
    const vars = this._coletarVariaveis();
    const processarLocal = (txt) => {
      let r = txt;
      for (const [k, v] of Object.entries(vars)) r = r.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
      return r;
    };
    document.getElementById('msg-preview-assunto').textContent = processarLocal(assunto);
    document.getElementById('msg-preview-corpo').innerHTML = processarLocal(corpo);
    box.style.display = 'block';
  }

  async _carregarHistoricoEmails() {
    let emails = [];
    try { emails = await this.api('/api/historico-emails'); } catch {}
    const el = document.getElementById('msg-historico-list');
    if (!el) return;
    if (!emails.length) {
      el.innerHTML = '<div style="text-align:center;color:#a0aec0;padding:30px;font-size:0.9rem">Nenhum email agendado ainda.</div>';
      return;
    }
    const statusCor = { pendente: '#d69e2e', enviado: '#27ae60', falha: '#e53e3e' };
    const statusIcon = { pendente: '⏳', enviado: '✅', falha: '❌' };
    el.innerHTML = `
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem">
          <thead>
            <tr style="border-bottom:2px solid #e2e8f0">
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Empresa</th>
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Email</th>
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Assunto</th>
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Status</th>
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Agendado para</th>
              <th style="text-align:left;padding:8px 10px;color:#718096;font-weight:600">Enviado em</th>
              <th style="padding:8px 4px"></th>
            </tr>
          </thead>
          <tbody>
            ${emails.map(e => `
              <tr style="border-bottom:1px solid #f0f0f0">
                <td style="padding:8px 10px;color:#2d3748">${e.empresas?.nome || (e.empresa_id ? e.empresa_id : '<span style="color:#a0aec0">— (avulso)</span>')}</td>
                <td style="padding:8px 10px;color:#4a5568">${e.email_destino}</td>
                <td style="padding:8px 10px;color:#4a5568;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${e.assunto}">${e.assunto}${e.anexos && e.anexos.length ? ` <span title="${e.anexos.length} anexo(s)">📎${e.anexos.length}</span>` : ''}</td>
                <td style="padding:8px 10px"><span style="font-weight:700;color:${statusCor[e.status] || '#718096'}">${statusIcon[e.status] || ''} ${e.status}</span>${e.mensagem_erro ? `<br><span style="font-size:0.72rem;color:#a0aec0" title="${e.mensagem_erro}">Erro</span>` : ''}</td>
                <td style="padding:8px 10px;color:#718096">${new Date(e.data_agendada).toLocaleString('pt-BR')}</td>
                <td style="padding:8px 10px;color:#718096">${e.data_envio_real ? new Date(e.data_envio_real).toLocaleString('pt-BR') : '—'}</td>
                <td style="padding:8px 4px">${e.status === 'pendente' ? `<button onclick="App._cancelarEmail(${e.id})" style="padding:3px 8px;background:#fff5f5;color:#e53e3e;border:1px solid #fed7d7;border-radius:5px;cursor:pointer;font-size:0.75rem">Cancelar</button>` : ''}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }

  async _cancelarEmail(id) {
    if (!confirm('Cancelar este email agendado?')) return;
    try {
      await this.api(`/api/emails-agendados/${id}`, { method: 'DELETE' });
      await this._carregarHistoricoEmails();
    } catch (err) { alert('Erro ao cancelar: ' + err.message); }
  }

  // ── Controle ADM ──────────────────────────────────────────────────────────
  async _abrirControleAdm() {
    try {
      const r = await this.api('/api/admin/auto-token', {
        method: 'POST',
        body: JSON.stringify({ email: this.usuarioEmail })
      });
      if (r.token) {
        sessionStorage.setItem('adm_token', r.token);
        sessionStorage.setItem('adm_email', this.usuarioEmail);
      }
    } catch {}
    window.open('/controle.adm', '_blank');
  }

  // ── Preenchimento de vários meses ─────────────────────────────────────────
  _initModalPreencher() {
    const modal  = document.getElementById('modal-preencher');
    const fechar = () => modal.classList.remove('show');
    document.getElementById('btn-preencher-close').addEventListener('click', fechar);
    modal.addEventListener('click', e => { if (e.target === modal) fechar(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !this._preenchendo) fechar(); });
    document.getElementById('btn-preencher-ok').addEventListener('click', () => this._preencherPeriodos('OK'));
    document.getElementById('btn-preencher-na').addEventListener('click', () => this._preencherPeriodos('Não Aplicável'));
    document.getElementById('preencher-file').addEventListener('change', e => {
      this._preencherAnexos.push(...e.target.files);
      e.target.value = '';
      this._atualizarPreviewPreencher();
    });
    document.getElementById('preencher-todas').addEventListener('change', e => {
      modal.querySelectorAll('.preencher-atv').forEach(c => { c.checked = e.target.checked; });
      this._atualizarModalPreencher();
    });
    document.getElementById('preencher-lista').addEventListener('change', e => {
      if (e.target.classList.contains('preencher-grupo'))
        e.target.closest('.preencher-bloco').querySelectorAll('.preencher-atv').forEach(c => { c.checked = e.target.checked; });
      this._atualizarModalPreencher();
    });
  }

  _atualizarPreviewPreencher() {
    this._renderAnexosPreview('preencher-anexos', [], this._preencherAnexos,
      i => { this._preencherAnexos.splice(i, 1); this._atualizarPreviewPreencher(); });
  }

  async _abrirModalPreencher(periodos) {
    const empresa = (this.currentTab === 'status' && this._statusEmpresaDetalhe?.empresa) || this.empresaSelecionada;
    if (!empresa) { alert('Abra o Checklist e selecione uma empresa primeiro.'); return; }
    document.getElementById('periodo-dropdown').classList.remove('show');

    const ordem = p => p.split('/').reverse().join('');
    this._preencherEmpresa  = empresa;
    this._preencherPeriodosSel = [...periodos].sort((a, b) => ordem(a).localeCompare(ordem(b)));
    document.getElementById('preencher-empresa').textContent = empresa.nome;
    document.getElementById('preencher-meses').innerHTML = this._preencherPeriodosSel.map(p => `<span class="preencher-mes">${p}</span>`).join('');
    document.getElementById('preencher-so-vazias').checked = true;
    document.getElementById('preencher-obs').value = '';
    this._preencherAnexos = [];
    this._preencherFiliais = [];
    this._atualizarPreviewPreencher();
    const lista = document.getElementById('preencher-lista');
    lista.innerHTML = '<div class="loading"></div>';
    document.getElementById('preencher-prazos').innerHTML = '';
    this._atualizarModalPreencher();
    document.getElementById('modal-preencher').classList.add('show');

    try {
      const [todas, filiais, integrados] = await Promise.all([
        this.api(`/api/empresas/${empresa.id}/atividades`),
        this.api(`/api/empresas/${empresa.id}/filiais`),
        this.api(`/api/empresas/${empresa.id}/grupos-integrados`)
      ]);
      if (this._preencherEmpresa !== empresa) return;
      const atividades = todas.filter(a => a.habilitada);
      const nasFiliais = g => filiais.length > 0 && integrados.includes(g);
      this._preencherFiliais = filiais;
      const cfg        = this._carregarGruposConfig();
      const regimesCfg = this._carregarAtividadeRegimes();
      const prazoDe = a => {
        const excecao = (regimesCfg[String(a.atividade_id)] || []).find(ex => ex.regime === (empresa.regime_tributario || ''));
        return excecao ? excecao.prazo : (cfg[a.grupo || 'Geral']?.prazo || '');
      };
      const grupos = {};
      atividades.forEach(a => { (grupos[a.grupo || 'Geral'] ||= []).push(a); });
      lista.innerHTML = Object.keys(grupos).sort().map(g => `
        <div class="preencher-bloco">
          <label class="preencher-linha preencher-titulo"><input type="checkbox" class="preencher-grupo">${g}${nasFiliais(g) ? `<span class="badge-integrado">+ ${filiais.length} ${filiais.length === 1 ? 'filial' : 'filiais'}</span>` : ''}</label>
          <div class="preencher-atvs">
            ${grupos[g].map(a => `<label class="preencher-linha"><input type="checkbox" class="preencher-atv" value="${a.atividade_id}" data-prazo="${prazoDe(a)}" data-filiais="${nasFiliais(g) ? 1 : ''}">${a.nome}</label>`).join('')}
          </div>
        </div>`).join('') || '<div class="historico-vazio">Nenhuma atividade habilitada para esta empresa</div>';

      // Atalhos por prazo (Mensal, Anual...), só quando há prazos configurados
      const prazos = [...new Set(atividades.map(prazoDe).filter(Boolean))].sort();
      const prazosEl = document.getElementById('preencher-prazos');
      prazosEl.innerHTML = prazos.map(p => `<button type="button" class="btn-regime" data-prazo="${p}">Marcar ${p}</button>`).join('');
      prazosEl.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => {
        lista.querySelectorAll('.preencher-atv').forEach(c => { c.checked = c.dataset.prazo === btn.dataset.prazo; });
        this._atualizarModalPreencher();
      }));
    } catch (e) {
      lista.textContent = 'Erro ao carregar atividades: ' + e.message;
    }
    this._atualizarModalPreencher();
  }

  _atualizarModalPreencher() {
    const modal   = document.getElementById('modal-preencher');
    const marcar  = (caixa, itens) => {
      const n = itens.filter(c => c.checked).length;
      caixa.checked = n > 0 && n === itens.length;
      caixa.indeterminate = n > 0 && n < itens.length;
    };
    const atvs = [...modal.querySelectorAll('.preencher-atv')];
    modal.querySelectorAll('.preencher-bloco').forEach(b =>
      marcar(b.querySelector('.preencher-grupo'), [...b.querySelectorAll('.preencher-atv')]));
    marcar(document.getElementById('preencher-todas'), atvs);

    const n = atvs.filter(c => c.checked).length, m = this._preencherPeriodosSel?.length || 0;
    const comFiliais = atvs.some(c => c.checked && c.dataset.filiais);
    document.getElementById('preencher-resumo').textContent = n
      ? `${n} ${n === 1 ? 'atividade' : 'atividades'} em ${m} ${m === 1 ? 'mês' : 'meses'}${comFiliais ? ', replicando os grupos integrados nas filiais' : ''}`
      : 'Escolha as atividades acima';
    ['btn-preencher-ok', 'btn-preencher-na'].forEach(id => { document.getElementById(id).disabled = !n || !!this._preenchendo; });
  }

  async _preencherPeriodos(status) {
    if (this._preenchendo) return;
    const empresa   = this._preencherEmpresa;
    const periodos  = this._preencherPeriodosSel;
    const marcadas  = [...document.querySelectorAll('#modal-preencher .preencher-atv:checked')];
    const ids       = marcadas.map(c => parseInt(c.value));
    const idsFilial = marcadas.filter(c => c.dataset.filiais).map(c => parseInt(c.value));
    const alvos     = [{ empresa, ids }, ...(idsFilial.length ? this._preencherFiliais : []).map(f => ({ empresa: f, ids: idsFilial }))];
    const observacao = document.getElementById('preencher-obs').value.trim();
    const soVazias  = document.getElementById('preencher-so-vazias').checked;
    if (!ids.length) return;
    if (!soVazias && !confirm(`Substituir o que já está preenchido nessas atividades de "${empresa.nome}"${alvos.length > 1 ? ' e das filiais' : ''}?\n\nAs observações e os anexos desses registros serão apagados.`)) return;

    this._preenchendo = true;
    this._atualizarModalPreencher();
    const resumo = document.getElementById('preencher-resumo');
    let feitas = 0, mantidas = 0;
    try {
      // Envia os documentos uma vez só, antes de gravar; se algum falhar, nada é marcado
      const anexos = [];
      for (const arquivo of this._preencherAnexos) {
        resumo.textContent = `Enviando ${arquivo.name}...`;
        anexos.push(await this._uploadAnexo(arquivo, `lote_${empresa.id}`));
      }
      for (const periodo of periodos) for (const alvo of alvos) {
        resumo.textContent = `Preenchendo ${periodo}${alvos.length > 1 ? ` em ${alvo.empresa.nome}` : ''}...`;
        const historico = await this.api(`/api/historico?empresa_id=${alvo.empresa.id}&periodo=${encodeURIComponent(periodo)}`);
        await Promise.all(alvo.ids.map(async id => {
          const antigos = historico.filter(h => h.atividade_id === id);
          if (soVazias && antigos.length) { mantidas++; return; }
          await this._gravarMarcacao({
            empresa_id: alvo.empresa.id, atividade_id: id,
            periodo, usuario: this.usuario, status, observacao, anexos,
            ...this._dadosMarcacao(empresa.id)
          }, antigos);
          feitas++;
        }));
      }
      this._periodosSelecionados?.clear();
      document.getElementById('modal-preencher').classList.remove('show');
      const rotulo = status === 'OK' ? 'OK' : 'Não Aplicável';
      alert(`${feitas} ${feitas === 1 ? 'marcação feita' : 'marcações feitas'} como ${rotulo}.` +
        (mantidas ? `\n${mantidas} já ${mantidas === 1 ? 'estava preenchida e foi mantida' : 'estavam preenchidas e foram mantidas'}.` : ''));
    } catch (err) {
      console.error(err);
      alert(`Erro ao preencher: ${err.message}\n\n${feitas} marcações foram feitas antes do erro. Você pode tentar de novo: as já preenchidas serão mantidas.`);
    } finally {
      this._preenchendo = false;
      this._atualizarModalPreencher();
      this.renderPeriodoDropdown();
      if (this.currentTab === 'status') await this._carregarStatus(true);
      else await this.atualizarConteudo();
    }
  }
}


const App = new GridFlowApp();
document.addEventListener('DOMContentLoaded', () => App.init());
window.App = App;

// ── Clara IA Widget ───────────────────────────────────────────────────────────
(function () {
  const history = [];

  function $(id) { return document.getElementById(id); }

  function addMessage(role, text) {
    history.push({ role, content: text });
    const wrap = $('clara-messages');
    const div = document.createElement('div');
    div.className = 'clara-msg ' + (role === 'user' ? 'clara-msg-user' : 'clara-msg-bot');
    const bubble = document.createElement('div');
    bubble.className = 'clara-bubble';
    bubble.textContent = text;
    div.appendChild(bubble);
    wrap.appendChild(div);
    wrap.scrollTop = wrap.scrollHeight;
  }

  function showTyping() {
    const wrap = $('clara-messages');
    const div = document.createElement('div');
    div.className = 'clara-msg clara-msg-bot';
    div.id = 'clara-typing';
    div.innerHTML = '<div class="clara-typing"><div class="clara-dot"></div><div class="clara-dot"></div><div class="clara-dot"></div></div>';
    wrap.appendChild(div);
    wrap.scrollTop = wrap.scrollHeight;
  }

  function hideTyping() { const t = $('clara-typing'); if (t) t.remove(); }

  function highlight(selector) {
    if (!selector) return;
    const el = document.querySelector(selector);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('clara-highlight');
    setTimeout(() => el.classList.remove('clara-highlight'), 3500);
  }

  async function send() {
    const input = $('clara-input');
    const text = (input.value || '').trim();
    if (!text) return;
    input.value = '';
    $('clara-send').disabled = true;

    addMessage('user', text);
    showTyping();

    try {
      const resp = await fetch(CONFIG.API_URL + '/api/clara', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + App.token },
        body: JSON.stringify({ messages: history })
      });
      const data = await resp.json();
      hideTyping();

      const resposta = data.resposta || 'Não consegui processar. Tente novamente.';
      addMessage('assistant', resposta);

      if (data.tab && window.App) App.mudarTab(data.tab);
      if (data.highlight) setTimeout(() => highlight(data.highlight), data.tab ? 400 : 0);
    } catch {
      hideTyping();
      addMessage('assistant', 'Ocorreu um erro de conexão. Verifique sua internet e tente novamente.');
    }

    $('clara-send').disabled = false;
    $('clara-input').focus();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const fab   = $('clara-fab');
    const panel = $('clara-panel');
    const close = $('clara-close');
    const input = $('clara-input');
    const btn   = $('clara-send');
    if (!fab) return;

    fab.addEventListener('click', () => panel.classList.toggle('open'));
    close.addEventListener('click', () => panel.classList.remove('open'));
    btn.addEventListener('click', send);
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  });
})();
