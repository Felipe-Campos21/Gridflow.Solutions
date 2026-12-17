// GridFlow Web - Controle de tempo e aba Desempenho (estende o GridFlowApp de app.js)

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
      this.periodo = t.periodo;
      document.getElementById('periodo-display').textContent = t.periodo;
      this.empresaSelecionada = t.empresa;
      this.mudarTab('dashboard');
    });
    setInterval(() => this._atualizarRelogios(), 1000);
    // Outra aba pode ter pausado ou finalizado
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.carregarTempo(); });
  },

  _tempoLigado() { return (this._tempo || []).find(t => t.rodando); },
  _tempoDaTela() {
    return (this._tempo || []).find(t => t.empresa_id === this.empresaSelecionada?.id && t.periodo === this.periodo);
  },
  _tempoPassado(t) { return t.rodando ? Math.max(0, Math.round((Date.now() - this._tempoRecebido) / 1000)) : 0; },

  // Campos comuns a toda marcação: hora local de quem marcou e, se for o caso, o relógio ligado.
  // empresaId é a empresa aberta na tela (a matriz, quando a marcação é de uma filial).
  _dadosMarcacao(empresaId, periodo) {
    const d = new Date(), t = this._tempoLigado();
    const data = d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return t && t.empresa_id === empresaId && t.periodo === periodo ? { data, tempo_sessao_id: t.id } : { data };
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
      const t = this._tempoDaTela(), chave = this.empresaSelecionada.id + '|' + this.periodo;
      const aviso = this._tempoAviso?.chave === chave ? this._tempoAviso.texto : '';
      const btn = (acao, classe, texto) => `<button class="btn ${classe} btn-sm" data-tempo="${acao}" ${this._tempoOcupado ? 'disabled' : ''}>${texto}</button>`;
      bar.innerHTML = `
        <div class="tempo-linha">
          <span class="tempo-ponto ${t?.rodando ? 'ligado' : ''}"></span>
          <span class="tempo-relogio" data-relogio="tela"></span>
          <span class="tempo-texto">${t?.rodando ? 'Contando o tempo' : t ? 'Pausado'
            : aviso ? _txt(aviso)
            : ligado ? `Relógio ligado em ${_txt(ligado.empresa?.nome)} (${ligado.periodo}). Iniciar aqui pausa lá.`
            : 'Inicie para registrar o tempo desta empresa'}</span>
          ${!t ? btn('iniciar', 'btn-primary', 'Iniciar')
            : (t.rodando ? btn('pausar', 'btn-secondary', 'Pausar') : btn('iniciar', 'btn-primary', 'Continuar')) +
              btn('finalizar', 'btn-success', 'Finalizar')}
        </div>
        <div class="tempo-alerta" style="display:none">Ligado há mais de 3 horas sem pausa. Se esqueceu o relógio ligado, corrija o tempo.
          ${btn('corrigir', 'btn-secondary', 'Corrigir')}</div>`;
      bar.querySelectorAll('[data-tempo]').forEach(b => b.addEventListener('click', () => this._clicarTempo(b.dataset.tempo)));
    }
    this._atualizarRelogios();
  },

  _atualizarRelogios() {
    const ligado = this._tempoLigado();
    if (ligado) {
      document.getElementById('tempo-chip').textContent =
        `${this._fmtRelogio(ligado.segundos + this._tempoPassado(ligado))} · ${ligado.empresa?.nome || ''}`;
    }
    const rel = document.querySelector('[data-relogio="tela"]');
    if (!rel) return;
    const t = this._tempoDaTela();
    rel.textContent = this._fmtRelogio(t ? t.segundos + this._tempoPassado(t) : 0);
    document.querySelector('#tempo-bar .tempo-alerta').style.display =
      t?.rodando && t.trecho + this._tempoPassado(t) > TEMPO_ALERTA ? '' : 'none';
  },

  async _clicarTempo(acao) {
    const t = this._tempoDaTela(), empresa = this.empresaSelecionada, periodo = this.periodo;
    this._tempoAviso = null;
    if (acao === 'iniciar') {
      await this._acaoTempo('/api/tempo/iniciar', {
        method: 'POST', body: JSON.stringify({ empresa_id: empresa.id, periodo, colaborador_id: this.colaborador.id })
      });
    } else if (acao === 'corrigir') {
      await this._corrigirTempo(t.id, t.segundos + this._tempoPassado(t), true);
    } else if (t) {
      const total = t.segundos + this._tempoPassado(t);
      const ok = await this._acaoTempo(`/api/tempo/${t.id}/${acao}`, { method: 'POST' });
      if (ok && acao === 'finalizar') {
        this._tempoAviso = { chave: empresa.id + '|' + periodo, texto: `Finalizado: ${this._fmtDuracao(total)} registrados` };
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

  // ── Aba Desempenho ────────────────────────────────────────────────────────
  _renderDesempenhoShell() {
    return `
      <div class="desempenho">
        <div class="card desemp-topo">
          <div>
            <div class="status-title">Desempenho</div>
            <div class="status-subtitle">Período: <strong style="color:var(--brand)">${_txt(this.periodo)}</strong></div>
          </div>
          <select id="desemp-colab" aria-label="Colaborador" style="display:none"></select>
        </div>
        <div id="desemp-corpo"><div class="loading"></div></div>
      </div>`;
  },

  async _carregarDesempenho() {
    const pedido = this._desempPedido = (this._desempPedido || 0) + 1;
    const d = new Date(), hoje = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    const col = this._desempColab || '';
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
      corpo.innerHTML = this._htmlResumo(dados) + this._htmlTempo(dados.tempo) + this._htmlPrazos(dados.prazos);
      this._ligarEventosDesempenho(corpo);
    } catch (e) {
      const corpo = document.getElementById('desemp-corpo');
      if (corpo && pedido === this._desempPedido) corpo.innerHTML = `<div class="card desemp-vazio">${_txt(e.message)}</div>`;
    }
  },

  // Compara com a média dos meses anteriores da própria empresa. Até 20% de diferença conta como "na média".
  _compararMedia(l) {
    if (!l.media) return { texto: 'Sem meses anteriores', classe: '' };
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
      ${item('Empresas acima da média', tempo.length ? `${acima} de ${tempo.length}` : '—')}
      ${item('Grupos concluídos no prazo', concluidos.length ? `${emDia} de ${concluidos.length}` : '—')}
      ${item('Grupos vencidos e pendentes', prazos.configurado ? vencidos : '—')}
    </div>`;
  },

  _htmlEmpresa(l) {
    return `<strong>${_txt(l.empresa_nome)}</strong>${l.empresa_codigo ? ` <span class="desemp-cod">${_txt(l.empresa_codigo)}</span>` : ''}`;
  },

  _htmlTempo(linhas) {
    const situacoes = { rodando: 'Contando', pausada: 'Pausado', finalizada: 'Finalizado' };
    return `<div class="card">
      <h3>Tempo por empresa</h3>
      ${!linhas.length ? '<div class="desemp-vazio">Nenhum tempo registrado neste período. Abra uma empresa no Checklist e clique em Iniciar.</div>' : `
      <div class="desemp-rolagem"><table class="desemp-tabela">
        <thead><tr><th>Empresa</th><th class="num">Atividades marcadas</th><th class="num">Tempo</th><th class="num">Média anterior</th><th>Comparação</th></tr></thead>
        <tbody>${linhas.map(l => {
          const c = this._compararMedia(l);
          return `
          <tr>
            <td><button class="desemp-abrir" aria-expanded="false" title="Ver registros">${this._htmlEmpresa(l)}</button></td>
            <td class="num">${l.atividades}</td>
            <td class="num"><strong>${this._fmtDuracao(l.segundos)}</strong></td>
            <td class="num" ${l.media ? `title="Média de ${l.meses_media} ${l.meses_media === 1 ? 'mês' : 'meses'}"` : ''}>${l.media ? this._fmtDuracao(l.media) : '—'}</td>
            <td><span class="desemp-selo ${c.classe}">${c.texto}</span></td>
          </tr>
          <tr class="desemp-detalhe" hidden><td colspan="5">
            ${l.sessoes.map(s => `<div class="desemp-sessao">
              <span>${new Date(s.iniciado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
              <span>${_txt(s.colaborador)}</span>
              <span><strong>${this._fmtDuracao(s.segundos)}</strong> · ${situacoes[s.situacao]}${s.ajustado ? ' · corrigido' : ''}</span>
              <span class="desemp-acoes">
                <button class="btn btn-secondary btn-sm" data-corrigir="${s.id}" data-segundos="${s.segundos}" data-aberto="${s.situacao === 'rodando' ? 1 : ''}">Corrigir</button>
                <button class="btn btn-secondary btn-sm" data-excluir="${s.id}">Excluir</button>
              </span>
            </div>`).join('')}
          </td></tr>`;
        }).join('')}</tbody>
      </table></div>`}
    </div>`;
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
          return `<tr>
            <td>${this._htmlEmpresa(l)}</td><td>${_txt(l.grupo)}</td>
            <td class="num">${l.feitas}/${l.total}</td>
            <td class="num">${this._fmtDataIso(l.limite)}</td>
            <td class="num">${l.concluido ? this._fmtDataIso(l.concluido) : '—'}</td>
            <td><span class="desemp-selo ${s.classe}">${s.texto}</span></td>
          </tr>`;
        }).join('')}</tbody>
      </table></div>`}
    </div>`;
  },

  _ligarEventosDesempenho(corpo) {
    corpo.querySelectorAll('.desemp-abrir').forEach(b => b.addEventListener('click', () => {
      const detalhe = b.closest('tr').nextElementSibling;
      detalhe.hidden = !detalhe.hidden;
      b.setAttribute('aria-expanded', String(!detalhe.hidden));
    }));
    corpo.querySelectorAll('[data-corrigir]').forEach(b => b.addEventListener('click', async () => {
      if (await this._corrigirTempo(b.dataset.corrigir, Number(b.dataset.segundos), !!b.dataset.aberto)) this._carregarDesempenho();
    }));
    corpo.querySelectorAll('[data-excluir]').forEach(b => b.addEventListener('click', async () => {
      if (!confirm('Excluir este registro de tempo? As atividades marcadas continuam marcadas.')) return;
      if (await this._alterarTempo(b.dataset.excluir, { method: 'DELETE' })) this._carregarDesempenho();
    }));
  }
});
