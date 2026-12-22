// Quem vê o quê, por setor.
//   Administrador: vê todos os setores.
//   Colaborador:   vê só os setores dele (sem setor = vê todos, como antes).
//   Encarregado:   vê os setores dele e os que o administrador liberou para acompanhar.
// Uma atividade pertence ao setor do seu grupo (conta_config, chave "grupos").
// Grupo sem setor aparece para todos; empresa sem setores marcados é atendida em todos.

const norm = s => String(s || '').trim().toLowerCase();

function lista(v) {
    if (Array.isArray(v)) return v.map(x => String(x || '').trim()).filter(Boolean);
    if (typeof v === 'string' && v.trim()) return [v.trim()];
    return [];
}

// Setores em que a pessoa trabalha (cai na coluna antiga "setor" se a nova estiver vazia)
function setoresDe(colab) {
    const l = lista(colab && colab.setores);
    return l.length ? l : lista(colab && colab.setor);
}

// null = sem restrição
function trabalhoDe(colab) {
    const l = setoresDe(colab);
    return l.length ? new Set(l.map(norm)) : null;
}

function visaoDe(colab) {
    if (!colab || colab.admin_conta) return null;
    const proprios = trabalhoDe(colab);
    if (!proprios) return null;
    if (colab.encarregado) lista(colab.setores_acompanha).forEach(s => proprios.add(norm(s)));
    return proprios;
}

function intersecao(a, b) {
    if (!a) return b;
    if (!b) return a;
    return new Set([...a].filter(s => b.has(s)));
}

function criarSetores({ sbFetch }) {
    // { "<grupo>": { setor, prazo } } da conta
    async function gruposDaConta(contaId) {
        const r = await sbFetch('conta_config?conta_id=eq.' + (contaId || 0) + '&chave=eq.grupos&select=valor');
        if (r.status >= 400) throw new Error('Falha ao carregar os grupos da conta');
        return (r.body && r.body[0] && r.body[0].valor) || {};
    }

    // Nome do setor como foi escrito (para exibir) e sua forma comparável
    function setorDaAtividade(a, grupos) {
        const nome = String((grupos[a.grupo || 'Geral'] || {}).setor || '').trim();
        return { nome, chave: norm(nome) };
    }

    // A atividade conta para esta empresa, vista por quem tem esta visão?
    function atividadeConta(a, emp, grupos, visao) {
        const { chave } = setorDaAtividade(a, grupos);
        if (!chave) return true;
        const atendidos = lista(emp && emp.setores).map(norm);
        if (atendidos.length && !atendidos.includes(chave)) return false;
        return !visao || visao.has(chave);
    }

    return { gruposDaConta, setorDaAtividade, atividadeConta };
}

module.exports = { criarSetores, visaoDe, trabalhoDe, setoresDe, intersecao, norm, lista };
