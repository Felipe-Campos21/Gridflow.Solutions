// Atividades padrão de cada setor: toda conta nova começa com elas, e uma conta que já existe
// pode puxar as de um setor pelo botão "Usar atividades padrão". Depois, cada escritório edita à vontade.
// dia_limite/mes_limite: prazo interno (mes_limite 0 = mesmo mês, 1 = mês seguinte, 2 = dois meses depois).

const MODELO = [
    { setor: 'Contabilidade', grupos: [
        { grupo: 'Recebimento de Documentos', prazo: 'Mensal', dia_limite: 5, mes_limite: 1,
          atividades: ['Extrato Bancário', 'Contas a pagar', 'Contas a receber'] },
        { grupo: 'Conciliação', prazo: 'Mensal', dia_limite: 15, mes_limite: 1,
          atividades: ['Banco', 'Caixa', 'Aplicações', 'Empréstimo', 'Parcelamento', 'Consórcio'] },
        { grupo: 'Cartão empresa', prazo: 'Mensal', dia_limite: 15, mes_limite: 1,
          atividades: ['Cartão Fatura', 'Cartão Vendas'] },
        { grupo: 'Fiscal Contabil', prazo: 'Mensal', dia_limite: 20, mes_limite: 1,
          atividades: ['Receitas', 'Custos', 'Fornecedores', 'Aluguel', 'Contas de resultado'] },
        { grupo: 'Impostos', prazo: 'Mensal', dia_limite: 20, mes_limite: 1,
          atividades: ['ICMS', 'Difal', 'ISSQN', 'Pis', 'Cofins', 'IRPJ', 'CSll'] },
        { grupo: 'Folha', prazo: 'Mensal', dia_limite: 20, mes_limite: 1,
          atividades: ['Salarios', 'Pro labore', 'Inss', 'FGTS'] },
        { grupo: 'Patrimonio', prazo: 'Mensal', dia_limite: 20, mes_limite: 1,
          atividades: ['Depreciações'] },
        { grupo: 'Estoque', prazo: 'Anual',
          atividades: ['Mercadorias'] },
        { grupo: 'Fechamento Anual', prazo: 'Anual',
          atividades: ['Balanço e DRE', 'ECD', 'ECF', 'Distribuição de lucros'] },
    ] },
    { setor: 'Fiscal', grupos: [
        { grupo: 'Documentos Fiscais', prazo: 'Mensal', dia_limite: 5, mes_limite: 1,
          atividades: ['Importar NF-e de saída', 'Importar NF-e de entrada', 'Canceladas e inutilizadas', 'Devoluções e bonificações', 'Conferir CFOP, CST e alíquotas'] },
        { grupo: 'Apuração Mensal', prazo: 'Mensal', dia_limite: 10, mes_limite: 1,
          atividades: ['PGDAS-D (Simples Nacional)', 'ICMS', 'ISS', 'PIS/COFINS', 'Enviar guias'] },
        { grupo: 'Obrigações Fiscais', prazo: 'Mensal', dia_limite: 15, mes_limite: 1,
          atividades: ['EFD ICMS/IPI', 'EFD-Contribuições', 'EFD-Reinf', 'DCTFWeb/MIT'] },
        { grupo: 'Apuração Trimestral', prazo: 'Trimestral',
          atividades: ['Base de cálculo (presunção)', 'IRPJ', 'CSLL', 'Enviar guias IRPJ/CSLL'] },
        { grupo: 'Fiscal Anual', prazo: 'Anual',
          atividades: ['Inventário (Bloco H)', 'Revisão do regime tributário'] },
    ] },
    { setor: 'Departamento Pessoal', grupos: [
        { grupo: 'Folha Mensal', prazo: 'Mensal', dia_limite: 3, mes_limite: 1,
          atividades: ['Receber variáveis', 'Calcular folha e pró-labore', 'Conferir INSS, IRRF e FGTS', 'Enviar holerites'] },
        { grupo: 'Encargos e eSocial', prazo: 'Mensal', dia_limite: 15, mes_limite: 1,
          atividades: ['Fechar eSocial', 'Guia do FGTS Digital', 'DARF de INSS/IRRF'] },
        { grupo: 'Movimentações de Pessoal', prazo: 'Eventual',
          atividades: ['Admissão', 'Férias', 'Rescisão', 'Afastamentos'] },
        { grupo: '13º Salário', prazo: 'Anual',
          atividades: ['1ª parcela', '2ª parcela', 'Encargos do 13º'] },
        { grupo: 'DP Anual', prazo: 'Anual',
          atividades: ['Informe de rendimentos', 'Programação de férias'] },
    ] },
    { setor: 'Financeiro', grupos: [
        { grupo: 'Contas a Receber', prazo: 'Mensal', dia_limite: 5, mes_limite: 1,
          atividades: ['Baixar PIX e boletos', 'Baixar cartão (líquido da taxa)', 'Cobrar inadimplentes'] },
        { grupo: 'Contas a Pagar', prazo: 'Mensal', dia_limite: 5, mes_limite: 1,
          atividades: ['Lançar títulos', 'Baixar pagamentos', 'Duplicidades e estornos'] },
        { grupo: 'Fechamento Financeiro', prazo: 'Mensal', dia_limite: 8, mes_limite: 1,
          atividades: ['Saldo dos bancos', 'Transferências entre contas', 'Lançamentos sem identificação', 'Empréstimos e tarifas', 'Fluxo de caixa'] },
    ] },
    { setor: 'Societário', grupos: [
        { grupo: 'Cadastro Inicial', prazo: 'Eventual',
          atividades: ['Contrato social e sócios', 'CNPJ e CNAE', 'Inscrições estadual e municipal', 'Alvarás e licenças', 'Certificado digital', 'Procurações'] },
        { grupo: 'Alterações Societárias', prazo: 'Eventual',
          atividades: ['Alteração contratual', 'Atualização nos órgãos'] },
        { grupo: 'Certidões', prazo: 'Mensal', dia_limite: 10, mes_limite: 0,
          atividades: ['Federal', 'Estadual', 'Municipal', 'FGTS (CRF)', 'Trabalhista'] },
        { grupo: 'Renovações Anuais', prazo: 'Anual',
          atividades: ['Alvará de funcionamento', 'Bombeiros', 'Renovar certificado digital', 'Aprovação das contas'] },
    ] },
];

// "Societario", "societário" e "SOCIETÁRIO" são o mesmo setor
const chave = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

function criarModeloPadrao({ sbFetch }) {
    async function consultar(endpoint, options) {
        const r = await sbFetch(endpoint, options);
        if (r.status >= 400) throw new Error((r.body && (r.body.message || r.body.details)) || 'Falha no banco (' + r.status + ')');
        return r.body || [];
    }

    function resumo() {
        return MODELO.map(m => ({ setor: m.setor, grupos: m.grupos.length, atividades: m.grupos.reduce((n, g) => n + g.atividades.length, 0) }));
    }

    // Acrescenta à conta os grupos do modelo que ela ainda não tem. Nunca altera nem apaga o que existe:
    // um grupo com o mesmo nome é mantido como está (o escritório pode tê-lo personalizado).
    // setorDestino: o nome do setor como a conta o escreve (ex.: "Societario").
    async function aplicar(contaId, setorDestino) {
        const modelo = MODELO.find(m => chave(m.setor) === chave(setorDestino));
        if (!modelo) return null;
        const destino = String(setorDestino).trim() || modelo.setor;

        const [atvs, cfgRows] = await Promise.all([
            consultar('atividades?conta_id=eq.' + contaId + '&select=grupo'),
            consultar('conta_config?conta_id=eq.' + contaId + '&chave=in.(grupos,setores)&select=chave,valor')
        ]);
        const grupos = (cfgRows.find(r => r.chave === 'grupos') || {}).valor || {};
        const setores = (cfgRows.find(r => r.chave === 'setores') || {}).valor || [];
        const existentes = new Set([...atvs.map(a => chave(a.grupo)), ...Object.keys(grupos).map(chave)]);

        const novos = modelo.grupos.filter(g => !existentes.has(chave(g.grupo)));
        const ignorados = modelo.grupos.filter(g => existentes.has(chave(g.grupo))).map(g => g.grupo);
        const linhas = novos.flatMap(g => g.atividades.map(nome => ({ conta_id: contaId, nome, grupo: g.grupo, ativo: 1 })));

        if (linhas.length) await consultar('atividades', { method: 'POST', body: linhas, prefer: 'return=minimal' });
        novos.forEach(g => {
            const c = { setor: destino, prazo: g.prazo };
            if (g.dia_limite) { c.dia_limite = g.dia_limite; c.mes_limite = g.mes_limite || 0; }
            grupos[g.grupo] = c;
        });
        if (!setores.some(s => chave(s) === chave(destino))) setores.push(destino);
        const agora = new Date().toISOString();
        await consultar('conta_config?on_conflict=conta_id,chave', {
            method: 'POST',
            body: [{ conta_id: contaId, chave: 'grupos', valor: grupos, atualizado_em: agora },
                   { conta_id: contaId, chave: 'setores', valor: setores, atualizado_em: agora }],
            prefer: 'resolution=merge-duplicates,return=minimal'
        });
        return { setor: destino, grupos_criados: novos.map(g => g.grupo), atividades_criadas: linhas.length, grupos_ignorados: ignorados };
    }

    // Conta nova: recebe todos os setores, na ordem do modelo
    async function aplicarTudo(contaId) {
        for (const m of MODELO) await aplicar(contaId, m.setor);
    }

    return { resumo, aplicar, aplicarTudo };
}

module.exports = { criarModeloPadrao, MODELO };
