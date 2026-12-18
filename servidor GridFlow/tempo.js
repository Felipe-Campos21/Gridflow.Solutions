// Controle de tempo por empresa e relatórios de desempenho (tempo e prazos)
const PERIODO_VALIDO = /^(0[1-9]|1[0-2])\/\d{4}$/;
const MAX_SEGUNDOS = 744 * 3600; // um mês inteiro

const chavePeriodo = p => p.slice(3) + p.slice(0, 2); // '05/2026' -> '202605'
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

// ── Expediente (modo automático) ──────────────────────────────────────────
// Config da conta (conta_config, chave 'expediente'):
//   { modo: 'manual' | 'automatico', fuso: 'America/Cuiaba', dias: { '0'..'6': [['07:30','11:30'], ...] } }
// '0' = domingo. No modo automático o relógio ligado só soma o tempo dentro desses horários:
// fora deles fica parado sozinho e volta a contar no próximo horário, mesmo com o navegador fechado.
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const DIA_MS = 86400000;

function normalizarExpediente(v) {
    if (!v || typeof v !== 'object') return null;
    const modo = v.modo === 'automatico' ? 'automatico' : 'manual';
    const fuso = typeof v.fuso === 'string' && v.fuso ? v.fuso : 'America/Sao_Paulo';
    try { new Intl.DateTimeFormat('pt-BR', { timeZone: fuso }); } catch { return null; }
    const dias = {};
    for (let d = 0; d < 7; d++) {
        const lista = v.dias && Array.isArray(v.dias[d]) ? v.dias[d] : [];
        if (lista.length > 4) return null;
        const trechos = [];
        for (const t of lista) {
            if (!Array.isArray(t) || !HORA.test(t[0]) || !HORA.test(t[1]) || t[0] >= t[1]) return null;
            trechos.push([t[0], t[1]]);
        }
        trechos.sort((a, b) => a[0].localeCompare(b[0]));
        for (let i = 1; i < trechos.length; i++) if (trechos[i][0] < trechos[i - 1][1]) return null;
        dias[d] = trechos;
    }
    if (modo === 'automatico' && !Object.values(dias).some(l => l.length)) return null;
    return { modo, fuso, dias };
}

const formatos = new Map();
// Quanto o relógio do fuso está à frente do UTC, em ms, no instante ms
function deslocamento(fuso, ms) {
    if (!formatos.has(fuso)) formatos.set(fuso, new Intl.DateTimeFormat('en-US', {
        timeZone: fuso, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
    }));
    const p = {};
    for (const x of formatos.get(fuso).formatToParts(new Date(ms))) p[x.type] = x.value;
    return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
// Hora local 'HH:MM' de um dia no fuso -> instante UTC em ms
function localParaUtc(fuso, ano, mes, dia, hhmm) {
    const local = Date.UTC(ano, mes, dia, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));
    return local - deslocamento(fuso, local - deslocamento(fuso, local));
}
// Trechos do expediente [início, fim] (ms) que encostam no intervalo (de, ate)
function trechosExpediente(exp, de, ate) {
    const hoje = new Date(de + deslocamento(exp.fuso, de)); // campos UTC = data local
    const trechos = [];
    for (let i = -1; i < 800; i++) {
        const dia = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), hoje.getUTCDate() + i));
        const [a, m, d] = [dia.getUTCFullYear(), dia.getUTCMonth(), dia.getUTCDate()];
        if (localParaUtc(exp.fuso, a, m, d, '00:00') >= ate) break;
        for (const [ini, fim] of exp.dias[dia.getUTCDay()] || []) {
            const t = [localParaUtc(exp.fuso, a, m, d, ini), localParaUtc(exp.fuso, a, m, d, fim)];
            if (t[1] > de && t[0] < ate) trechos.push(t);
        }
    }
    return trechos;
}
const automatico = exp => !!exp && exp.modo === 'automatico';

function segundosAtuais(s, agora = Date.now(), exp = null) {
    if (!s.rodando_desde) return s.segundos;
    const de = Date.parse(s.rodando_desde);
    if (!(agora > de)) return s.segundos;
    const ms = automatico(exp)
        ? trechosExpediente(exp, de, agora).reduce((t, [a, b]) => t + Math.min(b, agora) - Math.max(a, de), 0)
        : agora - de;
    return s.segundos + Math.round(ms / 1000);
}

// Agora está dentro do expediente? E quando isso muda (ms)? Só para o modo automático.
function momentoExpediente(exp, agora = Date.now()) {
    const proximos = trechosExpediente(exp, agora, agora + 8 * DIA_MS);
    const atual = proximos.find(([a]) => a <= agora);
    if (atual) return { contando: true, muda_em: atual[1] };
    return { contando: false, muda_em: proximos.length ? Math.min(...proximos.map(t => t[0])) : null };
}

// Dia limite do período. mesesDepois: 0 = no próprio mês, 1 = mês seguinte...
// Se o mês não tem o dia (ex: 31 em fevereiro), vale o último dia.
function dataLimite(periodo, dia, mesesDepois) {
    const mes = Number(periodo.slice(0, 2)) - 1 + mesesDepois, ano = Number(periodo.slice(3));
    const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate();
    return new Date(Date.UTC(ano, mes, Math.min(dia, ultimo))).toISOString().slice(0, 10);
}

// Mês (MM/AAAA) de um instante, no fuso do escritório
function mesLocal(iso, fuso) {
    const ms = Date.parse(iso), d = new Date(ms + deslocamento(fuso, ms));
    return String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + d.getUTCFullYear();
}

// O cronômetro é por empresa, não por mês. Os meses (competências) de uma sessão vêm das atividades
// marcadas com ela aberta. Registros antigos, de antes dessa regra, usam o período em que foram gravados.
// Uma linha por sessão que tocou o período pedido; a média é a das sessões anteriores finalizadas da empresa.
function resumirTempo({ sessoes, marcacoes, empresas, colaboradores, periodo, agora, expediente = null }) {
    const fuso = (expediente && expediente.fuso) || 'America/Sao_Paulo';
    const nomeCol = new Map(colaboradores.map(c => [c.id, c.nome]));
    const empPorId = new Map(empresas.map(e => [e.id, e]));
    const porSessao = {};
    for (const m of marcacoes) {
        const x = (porSessao[m.tempo_sessao_id] ||= {});
        (x[m.periodo] ||= new Set()).add(m.atividade_id);
    }
    const linhas = [];
    for (const s of sessoes) {
        const meses = Object.entries(porSessao[s.id] || {}).map(([p, atvs]) => ({ periodo: p, atividades: atvs.size }));
        if (!meses.length && s.periodo) meses.push({ periodo: s.periodo, atividades: 0 });
        // Sem nenhuma atividade marcada: aberta aparece em qualquer mês; finalizada, no mês em que terminou
        const entra = meses.length ? meses.some(m => m.periodo === periodo)
            : !s.finalizado_em || mesLocal(s.finalizado_em, fuso) === periodo;
        if (!entra) continue;
        const anteriores = sessoes.filter(o => o.empresa_id === s.empresa_id && o.id !== s.id && o.finalizado_em
            && Date.parse(o.iniciado_em) < Date.parse(s.iniciado_em));
        const emp = empPorId.get(s.empresa_id) || {};
        linhas.push({
            id: s.id, empresa_id: s.empresa_id, empresa_nome: emp.nome || '—', empresa_codigo: emp.codigo_interno || '',
            colaborador: nomeCol.get(s.colaborador_id) || '—',
            segundos: segundosAtuais(s, agora, expediente),
            situacao: s.finalizado_em ? 'finalizada' : s.rodando_desde ? 'rodando' : 'pausada',
            aberta: !s.finalizado_em, iniciado_em: s.iniciado_em, finalizado_em: s.finalizado_em || null, ajustado: s.ajustado,
            meses: meses.sort((a, b) => chavePeriodo(a.periodo).localeCompare(chavePeriodo(b.periodo))),
            media: anteriores.length ? Math.round(anteriores.reduce((t, o) => t + o.segundos, 0) / anteriores.length) : null,
            sessoes_media: anteriores.length
        });
    }
    return linhas.sort((a, b) => a.empresa_nome.localeCompare(b.empresa_nome) || Date.parse(a.iniciado_em) - Date.parse(b.iniciado_em));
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

    // Expediente da conta; null = modo manual (o relógio conta até alguém pausar)
    async function lerExpediente(contaId) {
        const r = await consultar('conta_config?conta_id=eq.' + (contaId || 0) + '&chave=eq.expediente&select=valor');
        return r.length ? normalizarExpediente(r[0].valor) : null;
    }

    // Soma o trecho em andamento. O filtro por rodando_desde evita contar duas vezes com duas abas abertas.
    async function parar(s, exp, extra = {}) {
        const filtro = 'id=eq.' + s.id + (s.rodando_desde ? '&rodando_desde=eq.' + encodeURIComponent(s.rodando_desde) : '&rodando_desde=is.null');
        return atualizar(filtro + '&finalizado_em=is.null', { segundos: segundosAtuais(s, Date.now(), exp), rodando_desde: null, ...extra });
    }

    async function abertas(contaId, colId) {
        const lista = await consultar('tempo_sessoes?conta_id=eq.' + contaId + '&colaborador_id=eq.' + colId + '&finalizado_em=is.null&order=id.asc');
        if (!lista.length) return [];
        const [emps, exp] = await Promise.all([
            consultar('empresas?id=in.(' + [...new Set(lista.map(s => s.empresa_id))].join(',') + ')&select=*'),
            lerExpediente(contaId)
        ]);
        const agora = Date.now(), auto = automatico(exp);
        const momento = auto ? momentoExpediente(exp, agora) : { contando: true, muda_em: null };
        return lista.map(s => {
            const segundos = segundosAtuais(s, agora, exp), rodando = !!s.rodando_desde;
            return {
                id: s.id, empresa_id: s.empresa_id, periodo: s.periodo, rodando, segundos,
                trecho: rodando ? segundos - s.segundos : 0,
                // Modo automático: contando = dentro do expediente agora; muda_em = segundos até começar ou parar
                auto: rodando && auto, contando: rodando && momento.contando,
                muda_em: rodando && momento.muda_em ? Math.max(0, Math.ceil((momento.muda_em - agora) / 1000)) : null,
                empresa: emps.find(e => e.id === s.empresa_id) || null
            };
        });
    }

    async function relatorioTempo(contaId, colId, periodo) {
        const cid = 'conta_id=eq.' + contaId;
        const [sessoes, empresas, colaboradores, marcacoes, expediente] = await Promise.all([
            consultarTudo('tempo_sessoes?' + cid + (colId ? '&colaborador_id=eq.' + colId : '') + '&order=id.asc'),
            consultarTudo('empresas?' + cid + '&select=id,nome,codigo_interno&order=id.asc'),
            consultarTudo('colaboradores?' + cid + '&select=id,nome&order=id.asc'),
            consultarTudo('historico?' + cid + '&tempo_sessao_id=not.is.null&select=tempo_sessao_id,atividade_id,periodo&order=id.asc'),
            lerExpediente(contaId)
        ]);
        return resumirTempo({ sessoes, marcacoes, empresas, colaboradores, periodo, agora: Date.now(), expediente });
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

        // Configuração do cronômetro: todos veem, só o administrador altera
        if (pathname === '/api/tempo/expediente' && method === 'GET') {
            return sendJson(res, 200, { expediente: await lerExpediente(contaId), pode_editar: !!sessao.admin_conta });
        }
        if (pathname === '/api/tempo/expediente' && method === 'PUT') {
            if (!sessao.admin_conta) return sendJson(res, 403, { erro: 'Apenas administradores podem configurar o cronômetro' });
            const exp = normalizarExpediente(body.expediente);
            if (!exp) return sendJson(res, 400, { erro: 'Horários inválidos. Confira se cada início vem antes do fim e se os horários não se sobrepõem.' });
            // Fecha o que já foi contado com a regra antiga, para a nova valer só daqui pra frente
            const antiga = await lerExpediente(contaId);
            const ligadas = await consultar('tempo_sessoes?conta_id=eq.' + contaId + '&rodando_desde=not.is.null&finalizado_em=is.null');
            const agora = new Date().toISOString();
            for (const s of ligadas) {
                await atualizar('id=eq.' + s.id + '&rodando_desde=eq.' + encodeURIComponent(s.rodando_desde),
                    { segundos: segundosAtuais(s, Date.parse(agora), antiga), rodando_desde: agora });
            }
            await consultar('conta_config?on_conflict=conta_id,chave', {
                method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
                body: { conta_id: contaId || 0, chave: 'expediente', valor: exp, atualizado_em: agora }
            });
            return sendJson(res, 200, { expediente: exp, pode_editar: true });
        }

        if (pathname === '/api/tempo/iniciar' && method === 'POST') {
            // O relógio é da empresa, não do mês: as atividades marcadas com ele aberto dizem as competências
            const empresaId = Number(body.empresa_id);
            if (!empresaId) return sendJson(res, 400, { erro: 'Empresa inválida' });
            const [doCol, exp] = await Promise.all([
                consultar('tempo_sessoes?conta_id=eq.' + contaId + '&colaborador_id=eq.' + colId + '&finalizado_em=is.null'),
                lerExpediente(contaId)
            ]);
            const atual = doCol.find(s => s.empresa_id === empresaId);
            for (const s of doCol) if (s.rodando_desde && s !== atual) await parar(s, exp);
            const agora = new Date().toISOString();
            if (!atual) {
                await consultar('tempo_sessoes', {
                    method: 'POST', prefer: 'return=minimal',
                    body: { conta_id: contaId, colaborador_id: colId, empresa_id: empresaId, rodando_desde: agora }
                });
            } else if (!atual.rodando_desde) {
                await atualizar('id=eq.' + atual.id + '&rodando_desde=is.null&finalizado_em=is.null', { rodando_desde: agora });
            }
            return sendJson(res, 200, await abertas(contaId, colId));
        }

        const m = pathname.match(/^\/api\/tempo\/(\d+)(?:\/(pausar|finalizar|atividades))?$/);
        if (m) {
            const s = (await consultar('tempo_sessoes?id=eq.' + m[1] + '&conta_id=eq.' + contaId))[0];
            if (!s || (!sessao.admin_conta && s.colaborador_id !== sessao.id)) return sendJson(res, 404, { erro: 'Registro de tempo não encontrado' });
            // O que foi marcado com esta sessão aberta, do mais antigo para o mais novo
            if (m[2] === 'atividades' && method === 'GET') {
                const itens = await consultarTudo('historico?tempo_sessao_id=eq.' + s.id + '&conta_id=eq.' + contaId +
                    '&select=id,empresa_id,periodo,status,data,observacao,usuario,atividades(nome,grupo),empresas(nome)&order=id.asc');
                return sendJson(res, 200, itens.map(({ atividades, empresas, ...h }) => ({
                    ...h, atividade_nome: atividades?.nome || null, atividade_grupo: atividades?.grupo || null,
                    filial: h.empresa_id !== s.empresa_id ? empresas?.nome || null : null
                })));
            }
            if (m[2] === 'atividades') return sendJson(res, 404, { erro: 'Endpoint não encontrado' });
            if (m[2] && method === 'POST') {
                if (!s.finalizado_em) await parar(s, await lerExpediente(contaId), m[2] === 'finalizar' ? { finalizado_em: new Date().toISOString() } : {});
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

module.exports = { criarRotasTempo, resumirTempo, calcularPrazos, dataLimite, segundosAtuais, normalizarExpediente, momentoExpediente };
