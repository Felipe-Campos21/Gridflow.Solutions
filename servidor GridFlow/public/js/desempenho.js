// GridFlow Web - Controle de tempo e relatório de Desempenho (estende o GridFlowApp de app.js)

const TEMPO_ALERTA = 3 * 3600; // relógio ligado sem pausa por mais que isso: provável esquecimento
const _txt = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

Object.assign(GridFlowApp.prototype, {
  // ── Formatos ──────────────────────────────────────────────────────────────
  _fmtRelogio(s) {
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map(n => String(n).padStart(2, '0')).join(':');
  },
  _fmtDuracao(s) {
    if (s < 60) return s + 's';
    const min = Math.round(s / 60), h = Math.floor(min / 60);
    return h ? `${h}h${min % 60 ? String(min % 60).padStart(2, '0') : ''}` : `${min}min`;
  },
  // Aceita "1:20", "1h20", "2h", "50min" ou "50" (minutos). Devolve segundos ou null.
  _lerDuracao(texto) {
    const t = String(texto).trim().toLowerCase().replace(/\s+/g, '');
    const m = t.match(/^(\d+)(?:h|:)(\d{1,2})?(?:min|m)?$/) || t.match(/^()(\d+)(?:min|m)?$/);
    if (!m || (m[1] && Number(m[2] || 0) > 59)) return null;
    return (Number(m[1] || 0) * 60 + Number(m[2] || 0)) * 60 || null;
  },
  _fmtDataIso(iso) { return iso.split('-').reverse().join('/'); },
  _fmtDataHora(iso) { return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); },

  // ── Relógio ───────────────────────────────────────────────────────────────
  _receberTempo(lista) {
    this._tempo = lista;
    this._tempoRecebido = Date.now();
    this._renderTempoBar();
  },
  async carregarTempo() {
    if (!this.colaborador?.id) return;
    const id = this.colaborador.id;
    try {
      const lista = await this.api(`/api/tempo?colaborador_id=${id}`);
      if (this.colaborador.id === id) this._receberTempo(lista);
    } catch (e) { console.error('[Tempo]', e.message); }
  },
  iniciarTempo() {
    this.carregarTempo();
    document.getElementById('tempo-chip').addEventListener('click', () => {
      const t = this._tempoLigado();
      if (!t?.empresa) return;
      this.empresaSelecionada = t.empresa;
      this.mudarTab('dashboard');
    });
    setInterval(() => this._atualizarRelogios(), 1000);
    // Outra aba pode ter pausado ou finalizado
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.carregarTempo(); });
  },

  _tempoLigado() { return (this._tempo || []).find(t => t.rodando); },
  // O relógio é por empresa, em qualquer mês: o mês de cada atividade marcada fica no histórico
  _tempoDaEmpresa(empresaId) { return (this._tempo || []).find(t => t.empresa_id === empresaId); },
  _tempoDaTela() { return this._tempoDaEmpresa(this.empresaSelecionada?.id); },
  // Segundos desde a última leitura do servidor. No modo automático só conta dentro do expediente,
  // e para na hora em que o expediente acaba (muda_em); aí o relógio é recarregado do servidor.
  _tempoPassado(t) {
    if (!t.rodando || t.contando === false) return 0;
    const passado = Math.max(0, Math.round((Date.now() - this._tempoRecebido) / 1000));
    return t.muda_em == null ? passado : Math.min(passado, t.muda_em);
  },
  _horaMudanca(t) {
    const d = new Date(this._tempoRecebido + t.muda_em * 1000), hoje = new Date();
    const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === hoje.toDateString()) return 'às ' + hora;
    const amanha = new Date(hoje); amanha.setDate(hoje.getDate() + 1);
    if (d.toDateString() === amanha.toDateString()) return 'amanhã às ' + hora;
    return d.toLocaleDateString('pt-BR', { weekday: 'long' }) + ' às ' + hora;
  },
  _textoRodando(t) {
    if (!t.auto) return 'Contando o tempo';
    if (t.contando) return `Contando o tempo (expediente até ${this._horaMudanca(t).replace(/^às /, '')})`;
    return 'Pausado automaticamente: fora do expediente.' + (t.muda_em != null ? ` Volta a contar ${this._horaMudanca(t)}.` : '');
  },

  // Campos comuns a toda marcação: hora local de quem marcou e, se houver, o relógio aberto dessa empresa
  // (ligado ou pausado, de qualquer mês). empresaId é a empresa aberta na tela (a matriz, quando a marcação é de uma filial).
  _dadosMarcacao(empresaId) {
    const d = new Date(), t = this._tempoDaEmpresa(empresaId);
    const data = d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return t ? { data, tempo_sessao_id: t.id } : { data };
  },

  async _acaoTempo(endpoint, options) {
    if (this._tempoOcupado) return false;
    this._tempoOcupado = true;
    this._renderTempoBar();
    try {
      this._receberTempo(await this.api(endpoint, options));
      return true;
    } catch (e) {
      alert(e.message);
      await this.carregarTempo();
      return false;
    } finally {
      this._tempoOcupado = false;
      this._renderTempoBar();
    }
  },

  _renderTempoBar() {
    const ligado = this._tempoLigado();
    document.getElementById('tempo-chip').style.display = ligado ? '' : 'none';
    const bar = document.getElementById('tempo-bar');
    if (bar && this.empresaSelecionada) {
      const t = this._tempoDaTela(), chave = String(this.empresaSelecionada.id);
      const aviso = this._tempoAviso?.chave === chave ? this._tempoAviso.texto : '';
      const btn = (acao, classe, texto) => `<button class="btn ${classe} btn-sm" data-tempo="${acao}" ${this._tempoOcupado ? 'disabled' : ''}>${texto}</button>`;
      bar.innerHTML = `
        <div class="tempo-linha">
          <span class="tempo-ponto ${t?.rodando ? (t.contando === false ? 'espera' : 'ligado') : ''}"></span>
          <span class="tempo-relogio" data-relogio="tela"></span>
          <span class="tempo-texto">${t?.rodando ? this._textoRodando(t) : t ? 'Pausado'
            : aviso ? _txt(aviso)
            : ligado ? `Relógio ligado em ${_txt(ligado.empresa?.nome)}. Iniciar aqui pausa lá.`
            : 'Inicie para registrar o tempo desta empresa. Vale para todos os meses que você marcar.'}</span>
          ${!t ? btn('iniciar', 'btn-primary', 'Iniciar')
            : (t.rodando ? btn('pausar', 'btn-secondary', 'Pausar') : btn('iniciar', 'btn-primary', 'Continuar')) +
              btn('finalizar', 'btn-success', 'Finalizar')}
          <button class="tempo-config" data-tempo="config" title="Configurar cronômetro (expediente automático ou manual)" aria-label="Configurar cronômetro">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </button>
        </div>
        <div class="tempo-alerta" style="display:none">Ligado há mais de 3 horas sem pausa. Se esqueceu o relógio ligado, corrija o tempo.
          ${btn('corrigir', 'btn-secondary', 'Corrigir')}</div>`;
      bar.querySelectorAll('[data-tempo]').forEach(b => b.addEventListener('click', () => this._clicarTempo(b.dataset.tempo)));
    }
    this._atualizarRelogios();
  },

  _atualizarRelogios() {
    const ligado = this._tempoLigado();
    // Modo automático: chegou a hora de começar ou parar, então pega o estado novo do servidor (no máximo a cada 30s)
    if (ligado?.muda_em != null && Date.now() - this._tempoRecebido >= ligado.muda_em * 1000
        && Date.now() - (this._tempoRecarga || 0) > 30000) {
      this._tempoRecarga = Date.now();
      this.carregarTempo();
    }
    if (ligado) {
      document.getElementById('tempo-chip').textContent =
        `${this._fmtRelogio(ligado.segundos + this._tempoPassado(ligado))} · ${ligado.empresa?.nome || ''}`;
    }
    const rel = document.querySelector('[data-relogio="tela"]');
    if (!rel) return;
    const t = this._tempoDaTela();
    rel.textContent = this._fmtRelogio(t ? t.segundos + this._tempoPassado(t) : 0);
    document.querySelector('#tempo-bar .tempo-alerta').style.display =
      t?.rodando && !t.auto && t.trecho + this._tempoPassado(t) > TEMPO_ALERTA ? '' : 'none';
  },

  async _clicarTempo(acao) {
    const t = this._tempoDaTela(), empresa = this.empresaSelecionada;
    if (acao === 'config') return this._abrirConfigTempo();
    this._tempoAviso = null;
    if (acao === 'iniciar') {
      await this._acaoTempo('/api/tempo/iniciar', {
        method: 'POST', body: JSON.stringify({ empresa_id: empresa.id, colaborador_id: this.colaborador.id })
      });
    } else if (acao === 'corrigir') {
      await this._corrigirTempo(t.id, t.segundos + this._tempoPassado(t), true);
    } else if (t) {
      const total = t.segundos + this._tempoPassado(t);
      const ok = await this._acaoTempo(`/api/tempo/${t.id}/${acao}`, { method: 'POST' });
      if (ok && acao === 'finalizar') {
        this._tempoAviso = { chave: String(empresa.id), texto: `Finalizado: ${this._fmtDuracao(total)} registrados. Veja em Relatório, na aba Desempenho.` };
        this._renderTempoBar();
      }
    }
  },

  async _corrigirTempo(id, segundosAtual, aberto) {
    const valor = prompt(`Qual foi o tempo certo? Exemplos: 1h20, 2h ou 50min.${aberto ? '\n\nO relógio ficará pausado depois da correção.' : ''}`, this._fmtDuracao(segundosAtual));
    if (valor === null) return false;
    const segundos = this._lerDuracao(valor);
    if (!segundos) { alert('Não entendi esse tempo. Use, por exemplo, 1h20, 2h ou 50min.'); return false; }
    return this._alterarTempo(id, { method: 'PUT', body: JSON.stringify({ segundos }) });
  },
  // O registro alterado pode ser de outra pessoa (administrador), então recarrega o próprio relógio
  async _alterarTempo(id, options) {
    try { await this.api(`/api/tempo/${id}`, options); }
    catch (e) { alert(e.message); return false; }
    await this.carregarTempo();
    return true;
  },

  // ── Configurar cronômetro (expediente) ────────────────────────────────────
  async _abrirConfigTempo() {
    let dados;
    try { dados = await this.api('/api/tempo/expediente'); }
    catch (e) { return alert(e.message); }
    const padrao = [['08:00', '12:00'], ['13:00', '18:00']];
    const exp = dados.expediente || { modo: 'manual', dias: { 1: padrao, 2: padrao, 3: padrao, 4: padrao, 5: padrao } };
    const pode = dados.pode_editar, dis = pode ? '' : 'disabled';
    const nomes = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    const hora = (v, campo, rot) => `<input type="time" data-campo="${campo}" value="${v || ''}" aria-label="${rot}" ${dis}>`;
    const linha = d => {
      const [a = [], b = []] = exp.dias?.[d] || [];
      return `<div class="exp-dia" data-dia="${d}">
        <label class="exp-nome"><input type="checkbox" data-campo="ativo" ${(exp.dias?.[d] || []).length ? 'checked' : ''} ${dis}>${nomes[d]}</label>
        <span class="exp-trecho">${hora(a[0], 'i1', nomes[d] + ', entrada')}<span>às</span>${hora(a[1], 'f1', nomes[d] + ', saída para o intervalo')}</span>
        <span class="exp-trecho">${hora(b[0], 'i2', nomes[d] + ', volta do intervalo')}<span>às</span>${hora(b[1], 'f2', nomes[d] + ', saída')}</span>
      </div>`;
    };
    let modal = document.getElementById('modal-expediente');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'modal-expediente';
      modal.className = 'modal';
      document.body.appendChild(modal);
      modal.addEventListener('click', e => { if (e.target === modal) modal.classList.remove('show'); });
      document.addEventListener('keydown', e => { if (e.key === 'Escape') modal.classList.remove('show'); });
    }
    modal.innerHTML = `<div class="modal-content" style="width:620px">
      <div class="modal-header"><h2>Configurar cronômetro</h2><button class="modal-close" data-fechar aria-label="Fechar">×</button></div>
      <div class="modal-body">
        <label class="exp-modo"><input type="radio" name="exp-modo" value="manual" ${exp.modo !== 'automatico' ? 'checked' : ''} ${dis}>
          <span><strong>Manual</strong><br>O relógio conta até alguém clicar em Pausar ou Finalizar.</span></label>
        <label class="exp-modo"><input type="radio" name="exp-modo" value="automatico" ${exp.modo === 'automatico' ? 'checked' : ''} ${dis}>
          <span><strong>Automático pelo expediente</strong><br>Com o relógio ligado, só conta nos horários abaixo. Fora deles pausa sozinho
          e volta a contar no próximo horário, mesmo com o navegador fechado. Pausar e Finalizar continuam funcionando.</span></label>
        <div class="exp-grade">
          <div class="exp-dia exp-cab"><span>Dia</span><span>Manhã (ou trecho único)</span><span>Tarde (opcional)</span></div>
          ${[1, 2, 3, 4, 5, 6, 0].map(linha).join('')}
        </div>
        ${pode ? `<button class="btn btn-secondary btn-sm" data-copiar>Copiar horário de segunda para terça a sexta</button>`
          : '<div class="exp-aviso">Só administradores podem alterar esta configuração. Ela vale para todo o escritório.</div>'}
        <div class="exp-rodape">
          <button class="btn btn-secondary" data-fechar>${pode ? 'Cancelar' : 'Fechar'}</button>
          ${pode ? '<button class="btn btn-primary" data-salvar>Salvar</button>' : ''}
        </div>
      </div>
    </div>`;
    modal.classList.add('show');
    modal.querySelectorAll('[data-fechar]').forEach(b => b.addEventListener('click', () => modal.classList.remove('show')));
    const grade = modal.querySelector('.exp-grade');
    const atualizar = () => {
      const auto = modal.querySelector('input[name="exp-modo"]:checked').value === 'automatico';
      grade.classList.toggle('exp-inativa', !auto);
      grade.querySelectorAll('.exp-dia[data-dia]').forEach(l => {
        const ativo = l.querySelector('[data-campo="ativo"]').checked;
        l.querySelectorAll('input[type="time"]').forEach(i => { i.disabled = !pode || !ativo; });
      });
    };
    modal.querySelectorAll('input[name="exp-modo"], [data-campo="ativo"]').forEach(i => i.addEventListener('change', atualizar));
    atualizar();
    modal.querySelector('[data-copiar]')?.addEventListener('click', () => {
      const seg = grade.querySelector('[data-dia="1"]');
      [2, 3, 4, 5].forEach(d => {
        const l = grade.querySelector(`[data-dia="${d}"]`);
        l.querySelectorAll('input').forEach(i => {
          const origem = seg.querySelector(`[data-campo="${i.dataset.campo}"]`);
          if (i.type === 'checkbox') i.checked = origem.checked; else i.value = origem.value;
        });
      });
      atualizar();
    });
    modal.querySelector('[data-salvar]')?.addEventListener('click', async e => {
      const modo = modal.querySelector('input[name="exp-modo"]:checked').value, dias = {};
      for (const l of grade.querySelectorAll('.exp-dia[data-dia]')) {
        const d = l.dataset.dia, v = c => l.querySelector(`[data-campo="${c}"]`).value;
        dias[d] = [];
        if (!l.querySelector('[data-campo="ativo"]').checked) continue;
        for (const [i, f] of [['i1', 'f1'], ['i2', 'f2']]) {
          if (!v(i) && !v(f)) continue;
          if (!v(i) || !v(f) || v(i) >= v(f)) return alert(`${nomes[d]}: preencha início e fim, com o início antes do fim.`);
          dias[d].push([v(i), v(f)]);
        }
        if (dias[d].length === 2 && dias[d][1][0] < dias[d][0][1]) return alert(`${nomes[d]}: a tarde precisa começar depois que a manhã termina.`);
        if (!dias[d].length) return alert(`${nomes[d]}: preencha os horários ou desmarque o dia.`);
      }
      if (modo === 'automatico' && !Object.values(dias).some(x => x.length)) return alert('Marque pelo menos um dia de expediente.');
      e.target.disabled = true;
      try {
        await this.api('/api/tempo/expediente', { method: 'PUT', body: JSON.stringify({
          expediente: { modo, fuso: Intl.DateTimeFormat().resolvedOptions().timeZone, dias }
        }) });
        modal.classList.remove('show');
        await this.carregarTempo();
      } catch (err) { alert(err.message); e.target.disabled = false; }
    });
  },

  // ── Relatório > Desempenho ────────────────────────────────────────────────
  _htmlFiltrosDesempenho() {
    return `<div class="desemp-topo">
      <div class="status-subtitle">Período: <strong style="color:var(--brand)">${_txt(this.periodo)}</strong>. Aparecem as sessões de trabalho com atividades deste mês. Para ver outro mês, troque no topo da tela.</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input id="desemp-busca" type="search" placeholder="Buscar empresa ou código..." autocomplete="off" aria-label="Buscar empresa">
        <select id="desemp-colab" aria-label="Colaborador" style="display:none"></select>
        <button class="btn btn-secondary btn-sm" id="desemp-config-tempo">Configurar cronômetro</button>
      </div>
    </div>`;
  },

  async _carregarDesempenho() {
    const pedido = this._desempPedido = (this._desempPedido || 0) + 1;
    const d = new Date(), hoje = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const col = this._desempColab || '';
    document.getElementById('desemp-corpo').innerHTML = '<div class="loading"></div>';
    try {
      const dados = await this.api(`/api/relatorio/desempenho?periodo=${encodeURIComponent(this.periodo)}&hoje=${hoje}${col ? '&colaborador_id=' + col : ''}`);
      const cols = dados.admin ? await this.api('/api/colaboradores') : [];
      const corpo = document.getElementById('desemp-corpo');
      if (!corpo || pedido !== this._desempPedido) return; // trocou de aba, mês ou filtro enquanto carregava
      const sel = document.getElementById('desemp-colab');
      if (dados.admin) {
        sel.style.display = '';
        sel.innerHTML = '<option value="">Todos os colaboradores</option>' +
          cols.filter(c => c.ativo).map(c => `<option value="${c.id}" ${String(c.id) === col ? 'selected' : ''}>${_txt(c.nome)}</option>`).join('');
        sel.onchange = () => { this._desempColab = sel.value; this._carregarDesempenho(); };
      }
      document.getElementById('desemp-config-tempo').onclick = () => this._abrirConfigTempo();
      const busca = document.getElementById('desemp-busca');
      busca.value = this._desempBusca || '';
      busca.oninput = () => { this._desempBusca = busca.value; this._filtrarDesempenho(); };
      this._desempDados = dados;
      corpo.innerHTML = '<div id="desemp-resumo-box"></div>' + this._htmlTempo(dados.tempo) + this._htmlPrazos(dados.prazos);
      this._ligarEventosDesempenho(corpo);
      this._filtrarDesempenho();
    } catch (e) {
      const corpo = document.getElementById('desemp-corpo');
      if (corpo && pedido === this._desempPedido) corpo.innerHTML = `<div class="card desemp-vazio">${_txt(e.message)}</div>`;
    }
  },

  // Compara a sessão com a média das sessões anteriores da própria empresa. Até 20% de diferença conta como "na média".
  _compararMedia(l) {
    if (!l.media) return { texto: 'Sem sessões anteriores', classe: '' };
    const dif = l.segundos - l.media, pct = dif / l.media;
    if (pct > 0.2) return { texto: `${this._fmtDuracao(dif)} a mais`, classe: 'ruim' };
    if (l.aberta) return { texto: 'Em andamento', classe: '' };
    if (pct < -0.2) return { texto: `${this._fmtDuracao(-dif)} a menos`, classe: 'bom' };
    return { texto: 'Na média', classe: '' };
  },
  _situacaoPrazo(l) {
    const n = Math.abs(l.dias), dias = n === 1 ? '1 dia' : `${n} dias`;
    if (l.concluido) return l.dias > 0 ? { texto: `${dias} adiantado`, classe: 'bom' }
      : l.dias < 0 ? { texto: `${dias} atrasado`, classe: 'ruim' } : { texto: 'No dia', classe: 'bom' };
    return l.dias < 0 ? { texto: `Pendente, vencido há ${dias}`, classe: 'ruim' }
      : { texto: l.dias ? `Pendente, vence em ${dias}` : 'Pendente, vence hoje', classe: l.dias <= 3 ? 'atencao' : '' };
  },

  _htmlResumo({ tempo, prazos }) {
    const total = tempo.reduce((s, l) => s + l.segundos, 0);
    const acima = tempo.filter(l => this._compararMedia(l).classe === 'ruim').length;
    const concluidos = prazos.linhas.filter(l => l.concluido);
    const emDia = concluidos.filter(l => l.dias >= 0).length;
    const vencidos = prazos.linhas.filter(l => !l.concluido && l.dias < 0).length;
    const item = (rotulo, valor) => `<div class="card desemp-numero"><div>${rotulo}</div><strong>${valor}</strong></div>`;
    return `<div class="desemp-resumo">
      ${item('Tempo registrado', total ? this._fmtDuracao(total) : '—')}
      ${item('Sessões acima da média', tempo.length ? `${acima} de ${tempo.length}` : '—')}
      ${item('Grupos concluídos no prazo', concluidos.length ? `${emDia} de ${concluidos.length}` : '—')}
      ${item('Grupos vencidos e pendentes', prazos.configurado ? vencidos : '—')}
    </div>`;
  },

  _chaveBusca(l) { return _txt(`${l.empresa_nome} ${l.empresa_codigo}`.toLowerCase()); },
  _filtrarDesempenho() {
    const q = (this._desempBusca || '').trim().toLowerCase();
    document.querySelectorAll('#desemp-corpo table.desemp-tabela').forEach(tab => {
      let visiveis = 0;
      tab.querySelectorAll('tbody tr[data-busca]').forEach(tr => {
        const mostra = !q || tr.dataset.busca.includes(q);
        tr.hidden = !mostra;
        visiveis += mostra;
        const det = tr.nextElementSibling;
        if (det?.classList.contains('desemp-detalhe')) det.hidden = !mostra || tr.querySelector('.desemp-abrir')?.getAttribute('aria-expanded') !== 'true';
      });
      const aviso = tab.closest('.card').querySelector('.desemp-sem-busca');
      if (aviso) aviso.hidden = !!visiveis;
    });
    // O resumo do topo considera só as empresas da busca
    const d = this._desempDados, box = document.getElementById('desemp-resumo-box');
    if (!d || !box) return;
    const bate = l => !q || this._chaveBusca(l).includes(q);
    box.innerHTML = this._htmlResumo({ tempo: d.tempo.filter(bate), prazos: { ...d.prazos, linhas: d.prazos.linhas.filter(bate) } });
  },
  _htmlEmpresa(l) {
    return `<strong>${_txt(l.empresa_nome)}</strong>${l.empresa_codigo ? ` <span class="desemp-cod">${_txt(l.empresa_codigo)}</span>` : ''}`;
  },

  _htmlTempo(linhas) {
    const situacoes = { rodando: 'Contando', pausada: 'Pausado', finalizada: 'Finalizado' };
    return `<div class="card">
      <h3>Tempo por empresa</h3>
      ${!linhas.length ? '<div class="desemp-vazio">Nenhuma sessão com atividades deste período. Abra uma empresa no Checklist, clique em Iniciar e marque as atividades.</div>' : `
      <div class="desemp-rolagem"><table class="desemp-tabela">
        <thead><tr><th>Empresa</th><th>Meses trabalhados</th><th>Início → Fim</th><th class="num">Tempo</th><th class="num">Média anterior</th><th>Comparação</th><th></th></tr></thead>
        <tbody>${linhas.map(l => {
          const c = this._compararMedia(l);
          const meses = l.meses.length ? l.meses.map(m => {
            const atual = m.periodo === this.periodo;
            return `<span class="desemp-mes ${atual ? 'atual' : ''}" title="${m.atividades} ${m.atividades === 1 ? 'atividade marcada' : 'atividades marcadas'}">${_txt(m.periodo)}${m.atividades ? ` (${m.atividades})` : ''}</span>`;
          }).join('') : '<span class="desemp-cod">Nenhuma atividade marcada ainda</span>';
          return `
          <tr data-busca="${this._chaveBusca(l)}">
            <td><button class="desemp-abrir" data-sessao="${l.id}" aria-expanded="false" title="Ver as atividades marcadas">${this._htmlEmpresa(l)}</button><div class="desemp-cod" style="padding-left:16px">${_txt(l.colaborador)}</div></td>
            <td><div class="desemp-meses">${meses}</div></td>
            <td class="desemp-quando">${this._fmtDataHora(l.iniciado_em)} →<br>${l.finalizado_em ? this._fmtDataHora(l.finalizado_em) : situacoes[l.situacao].toLowerCase()}</td>
            <td class="num"><strong>${this._fmtDuracao(l.segundos)}</strong>${l.ajustado ? '<div class="desemp-cod">corrigido</div>' : ''}</td>
            <td class="num" ${l.media ? `title="Média de ${l.sessoes_media} ${l.sessoes_media === 1 ? 'sessão anterior' : 'sessões anteriores'}"` : ''}>${l.media ? this._fmtDuracao(l.media) : '—'}</td>
            <td><span class="desemp-selo ${c.classe}">${c.texto}</span></td>
            <td><span class="desemp-acoes">
              <button class="btn btn-secondary btn-sm" data-corrigir="${l.id}" data-segundos="${l.segundos}" data-aberto="${l.situacao === 'rodando' ? 1 : ''}">Corrigir</button>
              <button class="btn btn-secondary btn-sm" data-excluir="${l.id}">Excluir</button>
            </span></td>
          </tr>
          <tr class="desemp-detalhe" hidden><td colspan="7"><div class="desemp-atvs"></div></td></tr>`;
        }).join('')}</tbody>
      </table></div>
      <div class="desemp-vazio desemp-sem-busca" hidden>Nenhuma empresa encontrada nesta busca.</div>`}
    </div>`;
  },

  // Atividades marcadas com a sessão aberta, por mês (o mês aberto no topo vem primeiro)
  async _abrirAtividadesSessao(botao) {
    const detalhe = botao.closest('tr').nextElementSibling, caixa = detalhe.querySelector('.desemp-atvs');
    const abrir = detalhe.hidden;
    detalhe.hidden = !abrir;
    botao.setAttribute('aria-expanded', String(abrir));
    if (!abrir || caixa.dataset.carregado) return;
    caixa.innerHTML = '<div class="loading"></div>';
    try {
      const itens = await this.api(`/api/tempo/${botao.dataset.sessao}/atividades`);
      caixa.dataset.carregado = '1';
      if (!itens.length) { caixa.innerHTML = '<div class="desemp-cod">Nenhuma atividade marcada com esta sessão.</div>'; return; }
      const porMes = {};
      itens.forEach(h => (porMes[h.periodo] ||= []).push(h));
      const chave = p => p.slice(3) + p.slice(0, 2);
      const meses = Object.keys(porMes).sort((a, b) => (b === this.periodo) - (a === this.periodo) || chave(a).localeCompare(chave(b)));
      caixa.innerHTML = meses.map(p => `
        <div class="desemp-atv-mes">
          <div class="desemp-atv-titulo">${_txt(p)} <span class="desemp-cod">· ${porMes[p].length} ${porMes[p].length === 1 ? 'marcação' : 'marcações'}</span></div>
          ${porMes[p].map(h => `<div class="desemp-atv">
            <span class="desemp-selo ${h.status === 'OK' ? 'bom' : 'ruim'}">${h.status === 'OK' ? 'OK' : 'N/A'}</span>
            <span class="desemp-atv-nome"><strong>${_txt(h.atividade_nome || 'Atividade removida')}</strong>${h.atividade_grupo ? ` <span class="desemp-cod">${_txt(h.atividade_grupo)}</span>` : ''}${h.filial ? ` <span class="desemp-cod">· filial ${_txt(h.filial)}</span>` : ''}${h.observacao ? `<div class="desemp-atv-obs">"${_txt(h.observacao)}"</div>` : ''}</span>
            <span class="desemp-cod">${_txt(h.data || '')} · ${_txt(h.usuario || '')}</span>
          </div>`).join('')}
        </div>`).join('');
    } catch (e) { caixa.innerHTML = `<div class="desemp-cod">${_txt(e.message)}</div>`; }
  },

  _htmlPrazos({ configurado, linhas }) {
    const vazio = !configurado
      ? 'Nenhum dia limite cadastrado. Cadastre em Atividades, na aba Grupos & Prazos.'
      : !linhas.length ? 'Nenhuma empresa com grupos de dia limite neste período.' : '';
    return `<div class="card">
      <h3>Prazos por grupo</h3>
      ${vazio ? `<div class="desemp-vazio">${vazio}</div>` : `
      <div class="desemp-rolagem"><table class="desemp-tabela">
        <thead><tr><th>Empresa</th><th>Grupo</th><th class="num">Feitas</th><th class="num">Limite</th><th class="num">Concluído em</th><th>Situação</th></tr></thead>
        <tbody>${linhas.map(l => {
          const s = this._situacaoPrazo(l);
          return `<tr data-busca="${this._chaveBusca(l)}">
            <td>${this._htmlEmpresa(l)}</td><td>${_txt(l.grupo)}</td>
            <td class="num">${l.feitas}/${l.total}</td>
            <td class="num">${this._fmtDataIso(l.limite)}</td>
            <td class="num">${l.concluido ? this._fmtDataIso(l.concluido) : '—'}</td>
            <td><span class="desemp-selo ${s.classe}">${s.texto}</span></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>
      <div class="desemp-vazio desemp-sem-busca" hidden>Nenhuma empresa encontrada nesta busca.</div>`}
    </div>`;
  },

  _ligarEventosDesempenho(corpo) {
    corpo.querySelectorAll('.desemp-abrir').forEach(b => b.addEventListener('click', () => this._abrirAtividadesSessao(b)));
    corpo.querySelectorAll('[data-corrigir]').forEach(b => b.addEventListener('click', async () => {
      if (await this._corrigirTempo(b.dataset.corrigir, Number(b.dataset.segundos), !!b.dataset.aberto)) this._carregarDesempenho();
    }));
    corpo.querySelectorAll('[data-excluir]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Excluir este registro de tempo? As atividades marcadas continuam marcadas.')) return;
      if (await this._alterarTempo(b.dataset.excluir, { method: 'DELETE' })) this._carregarDesempenho();
    }));
  }
});
