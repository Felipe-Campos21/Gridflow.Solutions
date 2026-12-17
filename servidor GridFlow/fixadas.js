// Lista "Empresas Buscadas" de cada pessoa, guardada em conta_config (chave fixadas_<id do colaborador>)
const PREFIXO = 'fixadas_';

function criarRotasFixadas({ sbFetch, readBody, sendJson }) {
    async function consultar(endpoint, options) {
        const r = await sbFetch(endpoint, options);
        if (r.status >= 400) throw new Error((r.body && r.body.message) || 'Falha no banco (' + r.status + ')');
        return r.body || [];
    }

    async function tratar(req, res, pathname, sessao) {
        const chave = PREFIXO + sessao.id, conta = 'conta_id=eq.' + sessao.conta_id;
        const linha = (await consultar('conta_config?' + conta + '&chave=eq.' + chave + '&select=valor'))[0];
        let ids = linha ? linha.valor : [];

        const remover = pathname.match(/^\/api\/fixadas\/(\d+)$/);
        if (req.method === 'GET' && !remover) {
            const empresas = ids.length ? await consultar('empresas?id=in.(' + ids.join(',') + ')&' + conta + '&ativo=eq.1&select=*') : [];
            // salvo = false: a pessoa ainda não tem lista no banco e o app pode trazer a do navegador
            return sendJson(res, 200, { salvo: !!linha, empresas: ids.map(id => empresas.find(e => e.id === id)).filter(Boolean) });
        }
        if (req.method === 'POST' && !remover) {
            const id = Number((await readBody(req)).empresa_id); // a conta da empresa já foi conferida em acessoPermitido
            if (!id) return sendJson(res, 400, { erro: 'empresa_id obrigatório' });
            if (!ids.includes(id)) ids = [...ids, id];
        } else if (req.method === 'DELETE' && remover) {
            ids = ids.filter(id => id !== Number(remover[1]));
        } else return sendJson(res, 404, { erro: 'Endpoint não encontrado' });

        await consultar('conta_config?on_conflict=conta_id,chave', {
            method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
            body: { conta_id: sessao.conta_id, chave, valor: ids, atualizado_em: new Date().toISOString() }
        });
        return sendJson(res, 200, { ok: true });
    }

    return async function rotasFixadas(req, res, pathname, sessao) {
        if (!/^\/api\/fixadas(\/|$)/.test(pathname)) return false;
        try { await tratar(req, res, pathname, sessao); }
        catch (e) {
            console.error('[Fixadas]', req.method, pathname, '-', e.message);
            sendJson(res, 500, { erro: 'Não foi possível salvar a lista de empresas buscadas. Tente novamente.' });
        }
        return true;
    };
}

module.exports = { criarRotasFixadas };
