// Controle de tempo por empresa e relatórios de desempenho (tempo e prazos)
const PERIODO_VALIDO = /^(0[1-9]|1[0-2])\/\d{4}$/;
const MAX_SEGUNDOS = 744 * 3600; // um mês inteiro

const chavePeriodo = p => p.slice(3) + p.slice(0, 2); // '05/2026' -> '202605'
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function segundosAtuais(s, agora = Date.now()) {
    return s.segundos + (s.rodando_desde ? Math.max(0, Math.round((agora - Date.parse(s.rodando_desde)) / 1000)) : 0);
}

// Dia limite do período. mesesDepois: 0 = no próprio mês, 1 = mês seguinte...
// Se o mês não tem o dia (ex: 31 em fevereiro), vale o último dia.
function dataLimite(periodo, dia, mesesDepois) {
    const mes = Number(periodo.slice(0, 2)) - 1 + mesesDepois, ano = Number(periodo.slice(3));
    const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
    return new Date(Date.UTC(ano, mes, Math.min(dia, ultimo))).toISOString().slice(0, 10);
}

// Soma o tempo por empresa no período e compara com a média dos meses anteriores dela
function resumirTempo({ sessoes, marcacoes, empresas, colaboradores, periodo, agora }) {
    const nomeCol = new Map(colaboradores.map(c => [c.id, c.nome]));
    const porEmpresa = new Map();
    for (const s of sessoes) {
        if (!porEmpresa.has(s.empresa_id)) porEmpresa.set(s.empresa_id, { atuais: [], anteriores: {} });
        const e = porEmpresa.get(s.empresa_id);
        if (s.periodo === periodo) e.atuais.push(s);
        else if (s.finalizado_em && chavePeriodo(s.periodo) < chavePeriodo(periodo))
            e.anteriores[s.periodo] = (e.anteriores[s.periodo] || 0) + s.segundos;
    }
    const atvPorSessao = {};
    for (const m of marcacoes) (atvPorSessao[m.tempo_sessao_id] ||= new Set()).add(m.atividade_id);

    const linhas = [];
    for (const [id, e] of porEmpresa) {
        if (!e.atuais.length) continue;
        const emp = empresas.find(x => x.id === id) || {};
        const anteriores = Object.values(e.anteriores);
        linhas.push({
            empresa_id: id, empresa_nome: emp.nome || '—', empresa_codigo: emp.codigo_interno || '',
            segundos: e.atuais.reduce((t, s) => t + segundosAtuais(s, agora), 0),
            aberta: e.atuais.some(s => !s.finalizado_em),
            atividades: new Set(e.atuais.flatMap(s => [...(atvPorSessao[s.id] || [])])).size,
            media: anteriores.length ? Math.round(anteriores.reduce((a, b) => a + b, 0) / anteriores.length) : null,
            meses_media: anteriores.length,
            sessoes: e.atuais.map(s => ({
                id: s.id, colaborador: nomeCol.get(s.colaborador_id) || '—', segundos: segundosAtuais(s, agora),
                situacao: s.finalizado_em ? 'finalizada' : s.rodando_desde ? 'rodando' : 'pausada',
                iniciado_em: s.iniciado_em, ajustado: s.ajustado
            })).sort((a, b) => a.iniciado_em.localeCompare(b.iniciado_em))
        });
    }
    return linhas.sort((a, b) => b.segundos - a.segundos);
}

// Situação de cada empresa + grupo mensal com dia limite cadastrado
function calcularPrazos({ empresas, atividades, habilitacoes, historico, grupos, regimes, periodo, hoje }) {
    const comPrazo = Object.entries(grupos).filter(([, c]) => c.dia_limite && (!c.prazo || c.prazo === 'Mensal'));
    const desligadas = new Set(habilitacoes.filter(h => !h.habilitada).map(h => h.empresa_id + ':' + h.atividade_id));
    const marcadas = new Map(historico.map(h => [h.empresa_id + ':' + h.atividade_id, h]));
    const linhas = [];
    for (const emp of empresas) {
        for (const [grupo, c] of comPrazo) {
            const atvs = atividades.filter(a => {
                if ((a.grupo || 'Geral') !== grupo || desligadas.has(emp.id + ':' + a.id)) return false;
                const excecao = (regimes[String(a.id)] || []).find(x => x.regime === (emp.regime_tributario || ''));
                return !excecao || excecao.prazo === 'Mensal';
            });
            const regs = atvs.map(a => marcadas.get(emp.id + ':' + a.id)).filter(Boolean);
            if (!atvs.length || (regs.length === atvs.length && regs.every(h => h.status === 'Não Aplicável'))) continue;
            const limite = dataLimite(periodo, Number(c.dia_limite), c.mes_limite === undefined ? 1 : Number(c.mes_limite));
            let concluido = null;
            if (regs.length === atvs.length) {
                for (const h of regs) {
                    const m = String(h.data || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/);
                    const dia = m && `${m[3]}-${m[2]}-${m[1]}`;
                    if (dia && (!concluido || dia > concluido)) concluido = dia;
                }
            }
            // dias > 0: adiantado (ou ainda falta); dias < 0: atrasado
            linhas.push({
                empresa_id: emp.id, empresa_nome: emp.nome, empresa_codigo: emp.codigo_interno || '', grupo,
                total: atvs.length, feitas: regs.length, limite, concluido,
                dias: diasEntre(concluido || hoje, limite)
            });
        }
    }
    return linhas.sort((a, b) => (!!a.concluido - !!b.concluido) || a.dias - b.dias || a.empresa_nome.localeCompare(b.empresa_nome));
}

function criarRotasTempo({ sbFetch, readBody, sendJson }) {
    async function consultar(endpoint, options) {
        const r = await sbFetch(endpoint, options);
        if (r.status >= 400) {
            const erro = new Error((r.body && r.body.message) || 'Falha no banco (' + r.status + ')');
            erro.codigo = r.body && r.body.code;
            throw erro;
        }
        return r.body || [];
    }
    // O Supabase devolve no máximo 1000 linhas por consulta
    async function consultarTudo(endpoint) {
        const tudo = [];
        for (;;) {
            const parte = await consultar(endpoint + '&limit=1000&offset=' + tudo.length);
            tudo.push(...parte);
            if (parte.length < 1000) return tudo;
        }
    }
    const atualizar = (filtro, body) => consultar('tempo_sessoes?' + filtro, { method: 'PATCH', body, prefer: 'return=representation' });

    // Soma o trecho em andamento. O filtro por rodando_desde evita contar duas vezes com duas abas abertas.
    async function parar(s, extra = {}) {
        const filtro = 'id=eq.' + s.id + (s.rodando_desde ? '&rodando_desde=eq.' + encodeURIComponent(s.rodando_desde) : '&rodando_desde=is.null');
        return atualizar(filtro + '&finalizado_em=is.null', { segundos: segundosAtuais(s), rodando_desde: null, ...extra });
    }

    async function abertas(contaId, colId) {
        const lista = await consultar('tempo_sessoes?conta_id=eq.' + contaId + '&colaborador_id=eq.' + colId + '&finalizado_em=is.null&order=id.asc');
        if (!lista.length) return [];
        const emps = await consultar('empresas?id=in.(' + [...new Set(lista.map(s => s.empresa_id))].join(',') + ')&select=*');
        return lista.map(s => ({
            id: s.id, empresa_id: s.empresa_id, periodo: s.periodo, rodando: !!s.rodando_desde, segundos: segundosAtuais(s),
            trecho: s.rodando_desde ? segundosAtuais(s) - s.segundos : 0,
            empresa: emps.find(e => e.id === s.empresa_id) || null
        }));
    }

    async function relatorioTempo(contaId, colId, periodo) {
        const cid = 'conta_id=eq.' + contaId;
        const [sessoes, empresas, colaboradores, marcacoes] = await Promise.all([
            consultarTudo('tempo_sessoes?' + cid + (colId ? '&colaborador_id=eq.' + colId : '') + '&order=id.asc'),
            consultarTudo('empresas?' + cid + '&select=id,nome,codigo_interno&order=id.asc'),
            consultarTudo('colaboradores?' + cid + '&select=id,nome&order=id.asc'),
            consultarTudo('historico?' + cid + '&periodo=eq.' + encodeURIComponent(periodo) + '&tempo_sessao_id=not.is.null&select=tempo_sessao_id,atividade_id&order=id.asc')
        ]);
        return resumirTempo({ sessoes, marcacoes, empresas, colaboradores, periodo, agora: Date.now() });
    }

    async function relatorioPrazos(contaId, colId, periodo, hoje) {
        const cid = 'conta_id=eq.' + contaId;
        const cfg = {};
        (await consultar('conta_config?' + cid + '&select=chave,valor')).forEach(c => { cfg[c.chave] = c.valor; });
        const grupos = cfg.grupos || {};
        if (!Object.values(grupos).some(g => g.dia_limite)) return { configurado: false, linhas: [] };
        let empresas = await consultarTudo('empresas?' + cid + '&ativo=eq.1&select=id,nome,codigo_interno,regime_tributario&order=id.asc');
        if (colId) {
            const minhas = new Set((await consultarTudo('colaborador_empresas?colaborador_id=eq.' + colId + '&select=empresa_id&order=empresa_id.asc')).map(v => v.empresa_id));
            empresas = empresas.filter(e => minhas.has(e.id));
        }
        const lotes = [];
        for (let i = 0; i < empresas.length; i += 100) lotes.push(empresas.slice(i, i + 100).map(e => e.id).join(','));
        const [atividades, historico, ...habilitacoes] = await Promise.all([
            consultarTudo('atividades?' + cid + '&ativo=eq.1&select=id,grupo&order=id.asc'),
            consultarTudo('historico?' + cid + '&periodo=eq.' + encodeURIComponent(periodo) + '&select=empresa_id,atividade_id,status,data&order=id.asc'),
            ...lotes.map(ids => consultarTudo('empresa_atividades?empresa_id=in.(' + ids + ')&select=empresa_id,atividade_id,habilitada&order=empresa_id.asc,atividade_id.asc'))
        ]);
        return {
            configurado: true,
            linhas: calcularPrazos({ empresas, atividades, habilitacoes: habilitacoes.flat(), historico, grupos, regimes: cfg.atv_regimes || {}, periodo, hoje })
        };
    }

    async function tratar(req, res, pathname, query, sessao) {
        const method = req.method, contaId = sessao.conta_id;
        const body = method === 'GET' ? {} : await readBody(req);
        // O administrador pode registrar por outro perfil (troca de usuário); os demais, só por si
        const colPedido = Number(body.colaborador_id || query.colaborador_id) || null;
        const colId = sessao.admin_conta && colPedido ? colPedido : sessao.id;

        if (pathname === '/api/tempo' && method === 'GET') return sendJson(res, 200, await abertas(contaId, colId));

        if (pathname === '/api/tempo/iniciar' && method === 'POST') {
            const empresaId = Number(body.empresa_id);
            if (!empresaId || !PERIODO_VALIDO.test(body.periodo)) return sendJson(res, 400, { erro: 'Empresa ou período inválido' });
            const doCol = await consultar('tempo_sessoes?conta_id=eq.' + contaId + '&colaborador_id=eq.' + colId + '&finalizado_em=is.null');
            const atual = doCol.find(s => s.empresa_id === empresaId && s.periodo === body.periodo);
            for (const s of doCol) if (s.rodando_desde && s !== atual) await parar(s);
            const agora = new Date().toISOString();
            if (!atual) {
                await consultar('tempo_sessoes', {
                    method: 'POST', prefer: 'return=minimal',
                    body: { conta_id: contaId, colaborador_id: colId, empresa_id: empresaId, periodo: body.periodo, rodando_desde: agora }
                });
            } else if (!atual.rodando_desde) {
                await atualizar('id=eq.' + atual.id + '&rodando_desde=is.null&finalizado_em=is.null', { rodando_desde: agora });
            }
            return sendJson(res, 200, await abertas(contaId, colId));
        }

        const m = pathname.match(/^\/api\/tempo\/(\d+)(?:\/(pausar|finalizar))?$/);
        if (m) {
            const s = (await consultar('tempo_sessoes?id=eq.' + m[1] + '&conta_id=eq.' + contaId))[0];
            if (!s || (!sessao.admin_conta && s.colaborador_id !== sessao.id)) return sendJson(res, 404, { erro: 'Registro de tempo não encontrado' });
            if (m[2] && method === 'POST') {
                if (!s.finalizado_em) await parar(s, m[2] === 'finalizar' ? { finalizado_em: new Date().toISOString() } : {});
            } else if (!m[2] && method === 'PUT') {
                const segundos = Math.round(Number(body.segundos));
                if (!(segundos > 0 && segundos <= MAX_SEGUNDOS)) return sendJson(res, 400, { erro: 'Tempo inválido' });
                await atualizar('id=eq.' + s.id, { segundos, rodando_desde: null, ajustado: true });
            } else if (!m[2] && method === 'DELETE') {
                await consultar('tempo_sessoes?id=eq.' + s.id, { method: 'DELETE' });
            } else return sendJson(res, 404, { erro: 'Endpoint não encontrado' });
            return sendJson(res, 200, await abertas(contaId, s.colaborador_id));
        }

        if (pathname === '/api/relatorio/desempenho' && method === 'GET') {
            const { periodo, hoje } = query;
            if (!PERIODO_VALIDO.test(periodo) || !/^\d{4}-\d{2}-\d{2}$/.test(hoje)) return sendJson(res, 400, { erro: 'Período inválido' });
            const filtro = sessao.admin_conta ? colPedido : sessao.id;
            const [tempo, prazos] = await Promise.all([
                relatorioTempo(contaId, filtro, periodo), relatorioPrazos(contaId, filtro, periodo, hoje)
            ]);
            return sendJson(res, 200, { admin: !!sessao.admin_conta, tempo, prazos });
        }
        return sendJson(res, 404, { erro: 'Endpoint não encontrado' });
    }

    return async function rotasTempo(req, res, pathname, query, sessao) {
        if (!/^\/api\/(tempo(\/|$)|relatorio\/desempenho$)/.test(pathname)) return false;
        try { await tratar(req, res, pathname, query, sessao); }
        catch (e) {
            console.error('[Tempo]', req.method, pathname, '-', e.message);
            if (e.codigo === '23505') sendJson(res, 409, { erro: 'O relógio já foi ligado em outra aba. Atualize a página.' });
            else sendJson(res, 500, { erro: 'Não foi possível acessar o controle de tempo. Tente novamente.' });
        }
        return true;
    };
}

module.exports = { criarRotasTempo, resumirTempo, calcularPrazos, dataLimite, segundosAtuais };
