// Servidor GridFlow v5 - Sistema de Autenticação Multi-Tenant
// Suporte: emails corporativos (dominio proprio), pseudo-corporativos (nome.empresa@gmail.com) e pessoais
// Sem dependencias externas alem do Node.js nativo
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');
const crypto = require('crypto');
const { criarRotasTempo } = require('./tempo');
const { criarRotasFixadas } = require('./fixadas');
const { criarModeloPadrao } = require('./modelo-padrao');
const { criarSetores, visaoDe, trabalhoDe, setoresDe, intersecao, lista: listaSetores } = require('./setores');

const PORT = process.env.PORT || 5000;
const PUBLIC = path.join(__dirname, 'public');

// Supabase config
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_KEY;

// Avisa no boot se SUPABASE_KEY não for a service_role key — a Admin API de
// autenticação (usada na recuperação de senha) exige service_role, e um erro
// de chave errada não deve ser confundido com "usuário já existe".
(function checarRoleSupabaseKey() {
    if (!SUPABASE_KEY) return;
    try {
        const payload = JSON.parse(Buffer.from(SUPABASE_KEY.split('.')[1], 'base64').toString());
        if (payload.role !== 'service_role') {
            console.error('[AVISO CRÍTICO] SUPABASE_KEY não é a service_role key (role="' + payload.role + '"). A criação de contas no Supabase Auth (recuperação de senha) vai falhar com 401/403. Configure a service_role key no Render.');
        }
    } catch (e) {
        console.error('[AVISO] Não foi possível validar o tipo de SUPABASE_KEY:', e.message);
    }
})();

// ------------------------------------------------------------------
// Helper: chamar a API REST do Supabase (base configurável)
// ------------------------------------------------------------------
function supabaseRequest(basePath, endpoint, options = {}) {
    return new Promise((resolve, reject) => {
          const fullUrl = new URL(SUPABASE_URL + basePath + endpoint);
          const body = options.body ? JSON.stringify(options.body) : null;
          const req = https.request({
                  hostname: fullUrl.hostname,
                  path: fullUrl.pathname + (fullUrl.search || ''),
                  method: options.method || 'GET',
                  headers: {
                            'apikey': SUPABASE_KEY,
                            'Authorization': 'Bearer ' + SUPABASE_KEY,
                            'Content-Type': 'application/json',
                            'Prefer': options.prefer || (options.method === 'POST' ? 'return=representation' : 'return=minimal'),
                            ...(options.headers || {})
                  }
          }, res => {
                  let data = '';
                  res.setEncoding('utf8'); // junta os pedaços sem quebrar acentos (ç, õ...) que caem na divisa
                  res.on('data', c => data += c);
                  res.on('end', () => {
                            try { resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); }
                            catch (e) { resolve({ status: res.statusCode, body: data }); }
                  });
          });
          req.on('error', reject);
          if (body) req.write(body);
          req.end();
    });
}

function sbFetch(endpoint, options = {}) {
    return supabaseRequest('/rest/v1/', endpoint, options);
}

// Lê todas as linhas de uma consulta, de 1000 em 1000: o Supabase corta cada resposta em 1000
// linhas, e o histórico de um ano já passa disso
async function sbFetchTodos(endpoint, ordem = 'id.asc') {
    const todos = [];
    for (let offset = 0; ; offset += 1000) {
        const r = await sbFetch(endpoint + '&order=' + ordem + '&limit=1000&offset=' + offset);
        if (r.status >= 400) return r;
        const lote = Array.isArray(r.body) ? r.body : [];
        todos.push(...lote);
        if (lote.length < 1000) return { status: r.status, body: todos };
    }
}

// Chama a API de autenticação do Supabase (GoTrue) — usada só para a
// recuperação de senha (criar conta-sombra + disparar email de reset).
function sbAuthFetch(endpoint, options = {}) {
    return supabaseRequest('/auth/v1', endpoint, options);
}

// ------------------------------------------------------------------
// Email: Resend (API HTTPS — Render bloqueia conexões SMTP diretas)
// ------------------------------------------------------------------
const HOSTINGER_EMAIL = process.env.HOSTINGER_EMAIL || 'contato@gridflow.solutions';
const RESEND_API_KEY = process.env.RESEND_API_KEY;

function processarTemplate(bodyHtml, variaveis) {
    let resultado = bodyHtml;
    for (const [chave, valor] of Object.entries(variaveis || {})) {
        const regex = new RegExp(`\\{${chave}\\}`, 'g');
        resultado = resultado.replace(regex, valor || '');
    }
    return resultado;
}

// Baixa um arquivo de uma URL pública (ex.: Supabase Storage) para anexar ao email
function baixarArquivo(fileUrl) {
    return new Promise((resolve, reject) => {
        https.get(fileUrl, res => {
            if (res.statusCode >= 400) { reject(new Error('HTTP ' + res.statusCode)); return; }
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
        }).on('error', reject);
    });
}

async function montarAnexosResend(anexos) {
    if (!Array.isArray(anexos) || !anexos.length) return undefined;
    const resultado = [];
    for (const a of anexos) {
        try {
            const buf = await baixarArquivo(a.url);
            resultado.push({ filename: a.nome || 'anexo', content: buf.toString('base64') });
        } catch (e) {
            console.error('[Email] Falha ao baixar anexo', a.nome, '-', e.message);
        }
    }
    return resultado.length ? resultado : undefined;
}

async function enviarEmailSmtp(emailObj) {
    if (!RESEND_API_KEY) return { ok: false, erro: 'RESEND_API_KEY não configurada' };

    const attachments = await montarAnexosResend(emailObj.anexos);
    const body = JSON.stringify({
        from: `GridFlow Solutions <${HOSTINGER_EMAIL}>`,
        to: [emailObj.email_destino],
        subject: emailObj.assunto,
        html: emailObj.corpo_processado,
        ...(attachments ? { attachments } : {})
    });

    return new Promise(resolve => {
        const req = https.request({
            hostname: 'api.resend.com',
            path: '/emails',
            method: 'POST',
            headers: {
                'Authorization': 'Bearer ' + RESEND_API_KEY,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)
            }
        }, res => {
            let data = '';
            res.setEncoding('utf8'); // junta os pedaços sem quebrar acentos (ç, õ...) que caem na divisa
            res.on('data', c => data += c);
            res.on('end', () => {
                let parsed = null;
                try { parsed = data ? JSON.parse(data) : null; } catch (e) { /* resposta não-JSON */ }
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve({ ok: true, messageId: parsed && parsed.id });
                } else {
                    resolve({ ok: false, erro: (parsed && parsed.message) || data || ('HTTP ' + res.statusCode) });
                }
            });
        });
        req.on('error', e => resolve({ ok: false, erro: e.message }));
        req.write(body);
        req.end();
    });
}

// Cron: processa emails pendentes a cada CRON_INTERVAL ms (padrão: 5 min)
setInterval(async () => {
    if (!RESEND_API_KEY) return;
    try {
        const now = new Date().toISOString();
        const pendentes = await sbFetch(
            'emails_agendados?status=eq.pendente&data_agendada=lte.' + encodeURIComponent(now) + '&order=data_agendada.asc&limit=10'
        );
        if (!pendentes.body || pendentes.body.length === 0) return;
        console.log(`[Email Cron] Processando ${pendentes.body.length} email(s) pendente(s)...`);

        for (const emailAgendado of pendentes.body) {
            const { id, tentativas, max_tentativas } = emailAgendado;
            if (tentativas >= (max_tentativas || 3)) {
                await sbFetch(`emails_agendados?id=eq.${id}`, {
                    method: 'PATCH',
                    body: { status: 'falha', atualizado_em: new Date().toISOString() }
                });
                continue;
            }
            const resultado = await enviarEmailSmtp(emailAgendado);
            if (resultado.ok) {
                await sbFetch(`emails_agendados?id=eq.${id}`, {
                    method: 'PATCH',
                    body: { status: 'enviado', data_envio_real: new Date().toISOString(), tentativas: tentativas + 1, atualizado_em: new Date().toISOString() }
                });
                console.log(`[Email Cron] Email ${id} enviado para ${emailAgendado.email_destino}`);
            } else {
                await sbFetch(`emails_agendados?id=eq.${id}`, {
                    method: 'PATCH',
                    body: { tentativas: tentativas + 1, mensagem_erro: resultado.erro, atualizado_em: new Date().toISOString() }
                });
                console.error(`[Email Cron] Falha no email ${id}: ${resultado.erro}`);
            }
        }
    } catch (error) {
        console.error('[Email Cron] Erro:', error.message);
    }
}, parseInt(process.env.CRON_INTERVAL) || 300000);

// ------------------------------------------------------------------
// Recuperação de senha: URL de redirect após o link mágico do Supabase
// ------------------------------------------------------------------
const PASSWORD_RESET_REDIRECT_URL = process.env.PASSWORD_RESET_REDIRECT_URL || 'https://gridflow.solutions/redefinir-senha';

// ------------------------------------------------------------------
// Helper: hash de senha (SHA-256)
// ------------------------------------------------------------------
function hashSenha(senha) {
    return crypto.createHash('sha256').update(senha + 'gridflow_salt_2024').digest('hex');
}

// ------------------------------------------------------------------
// Clara IA — Gemini
// ------------------------------------------------------------------
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';

const CLARA_SYSTEM = `Você é a Clara, assistente inteligente do GridFlow — sistema de gestão de atividades contábeis para escritórios de contabilidade.
Sua missão: ajudar usuários a usar o GridFlow, tirar dúvidas e orientar passo a passo com simpatia e clareza.
Responda SEMPRE em português brasileiro. Seja simpática, clara e objetiva.

REGRA IMPORTANTE: Responda SEMPRE em JSON válido com esta estrutura exata (sem texto fora do JSON):
{
  "resposta": "sua resposta aqui (pode usar quebras de linha com \\n)",
  "highlight": "#seletor-css (opcional — apenas quando quiser destacar um elemento na tela)",
  "tab": "nome-da-aba (opcional — apenas quando precisar levar o usuário para outra aba)"
}

ABAS DISPONÍVEIS (use no campo "tab"):
- dashboard → Checklist (aba principal)
- atividades → Gerenciador de Atividades
- configurar → Configurar atividades por empresa
- empresas → Cadastro de empresas
- colaboradores → Gerenciamento da equipe
- relatorio → Relatórios: abas Anotações, Histórico de Atividades e Desempenho (tempo e prazos)
- status → Status Geral
- mensagens → Mensagens & Emails (templates, agendamento e histórico de envios)

SELETORES PARA HIGHLIGHT (use no campo "highlight"):
- Botão de período: #btn-periodo
- Aba Checklist: .nav-item[data-tab="dashboard"]
- Aba Atividades: .nav-item[data-tab="atividades"]
- Aba Configurar: .nav-item[data-tab="configurar"]
- Aba Empresas: .nav-item[data-tab="empresas"]
- Aba Colaboradores: .nav-item[data-tab="colaboradores"]
- Aba Relatório: .nav-item[data-tab="relatorio"]
- Aba Mensagens: .nav-item[data-tab="mensagens"]
- Aba Status: .nav-item[data-tab="status"]
- Desempenho (dentro do Relatório, use com tab "relatorio"): .rel-subtab-btn[data-subtab="desempenho"]
- Controle de tempo (no checklist, com uma empresa aberta): #tempo-bar
- Avatar/troca de usuário: #user-switch
- Busca de empresas: #emp-search

FUNCIONALIDADES DO GRIDFLOW:

CHECKLIST (dashboard):
- Aba principal. Selecione o período clicando no botão 📅 no topo.
- Na lista à esquerda, selecione a empresa cliente para ver as atividades dela.
- Atividades são organizadas por grupos: Conciliação, Fiscal x Contabilidade, etc.
- Clique em qualquer atividade para abrir o modal e registrar o status (Feito, Pendente, Aguardando, Em Andamento, Não se Aplica).
- Pode adicionar uma observação/nota ao registrar.
- No painel de Anotações (lado esquerdo): pode preencher um Assunto (opcional) para nomear/classificar a anotação da empresa naquele período. O assunto aparece no relatório e pode ser filtrado.
- "Configurar grupos integrados": define quais grupos, ao registrar na matriz, são automaticamente replicados nas filiais.
- "Resetar": apaga todos os registros da empresa no período atual.
- Controle de tempo: com a empresa aberta, use Iniciar, Pausar e Finalizar acima das atividades. Só um relógio fica ligado por pessoa; iniciar outra empresa pausa a anterior.
- Preencher vários meses: no botão de período, marque as caixas dos meses e clique em Preencher. Dá para escolher grupos/atividades, escrever uma observação e anexar documentos para todas as marcações.
- Empresas com filiais: ao selecionar a matriz, as atividades de todos os grupos integrados são replicadas automaticamente.

ATIVIDADES (atividades):
- Lista todas as atividades disponíveis, organizadas por grupo.
- Botão "Nova Atividade" (canto superior direito) para criar novas atividades.
- Ícone lápis (✏️) para editar nome ou grupo de uma atividade.
- Atividades podem ser ativadas/desativadas.

CONFIGURAR (configurar):
- Selecione uma empresa para ver e configurar quais atividades ela deve realizar.
- Toggle on/off para cada atividade — atividades desligadas não aparecem no checklist daquela empresa.

EMPRESAS (empresas):
- Lista todas as empresas cadastradas.
- Busca por nome, CNPJ, código ou município.
- Botão "Nova Empresa" para cadastrar um novo cliente.
- Campos: Nome, Código, CNPJ, Município, Regime (Simples Nacional, Lucro Presumido, Lucro Real, MEI).
- Pode definir uma empresa como Matriz e vincular Filiais a ela.
- Pode marcar empresa como ativa ou inativa.

COLABORADORES (colaboradores):
- Lista todos os membros da equipe do escritório.
- Botão "Novo Colaborador" para cadastrar.
- Campos: Nome, Email, Senha, Perfil (Admin ou Colaborador).
- Admin: acesso total ao sistema, vê todas as empresas.
- Colaborador: vê apenas as empresas vinculadas a ele.
- Seção "Empresas Vinculadas": define quais empresas cada colaborador gerencia.
- Foto de perfil: no modal de edição, clique na área da foto para trocar.

RELATÓRIO (relatorio):
- Mostra todas as anotações registradas nos checklists.
- Exibe empresa, código, período, assunto (se preenchido), usuário, data e texto da anotação.
- Pode editar (✏️) ou excluir (🗑️) cada anotação.
- Campo de busca filtra por empresa, código da empresa, texto ou usuário.
- Filtro de período mostra apenas períodos que têm anotações (não todos os períodos).
- Filtro de usuário para ver anotações de um colaborador específico.
- Filtro de assunto para filtrar por tema.
- Contador: mostra quantas anotações por empresa no topo dos resultados.

STATUS GERAL (status):
- Visão geral de andamento de todas as empresas.
- Mostra atividades concluídas, pendentes ou não iniciadas.
- Filtre por colaborador ou regime tributário.
- Ao abrir uma empresa, cada mês mostra o que falta fazer e o que já foi feito. Clique na atividade para registrar ou alterar, ou no botão Preencher do mês para marcar várias.

DESEMPENHO (aba dentro de Relatório):
- Tempo: quanto cada empresa consumiu no período, comparado com a média dos meses anteriores dela. Clique na empresa para ver, corrigir ou excluir os registros.
- Prazos: mostra se cada grupo foi concluído adiantado, no dia ou atrasado. O dia limite é cadastrado em Atividades → Grupos & Prazos, só para grupos mensais.
- Cada colaborador vê os próprios dados; o administrador vê os de todos.

TROCA DE USUÁRIO:
- Clique no nome/avatar no canto inferior esquerdo da barra lateral.
- Escolha seu perfil na lista.
- Botão "Sair da conta" para logout.

PERÍODO:
- O período ativo aparece no botão 📅 no topo da tela.
- Clique no botão para abrir o seletor de período.
- Períodos são meses/anos (ex: Janeiro/2025).
- É possível criar novos períodos e gerenciar anos.`;

function geminiFetch(messages) {
    return new Promise((resolve, reject) => {
        if (!GEMINI_KEY) { resolve(null); return; }
        const body = JSON.stringify({
            systemInstruction: { parts: [{ text: CLARA_SYSTEM }] },
            contents: messages,
            generationConfig: { temperature: 0.7, maxOutputTokens: 1024, responseMimeType: 'application/json' }
        });
        const req = https.request({
            hostname: 'generativelanguage.googleapis.com',
            path: '/v1beta/models/gemini-1.5-flash:generateContent?key=' + GEMINI_KEY,
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
        }, res => {
            let data = '';
            res.setEncoding('utf8'); // junta os pedaços sem quebrar acentos (ç, õ...) que caem na divisa
            res.on('data', c => data += c);
            res.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve(null); } });
        });
        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

// ------------------------------------------------------------------
// Dominios genericos (nao podem ser conta corporativa por dominio)
// ------------------------------------------------------------------
const DOMINIOS_GENERICOS = new Set([
    'gmail.com','googlemail.com','hotmail.com','hotmail.com.br',
    'outlook.com','outlook.com.br','live.com','live.com.br',
    'yahoo.com','yahoo.com.br','icloud.com','me.com','mac.com',
    'uol.com.br','bol.com.br','terra.com.br','ig.com.br',
    'r7.com','oi.com.br','protonmail.com','proton.me',
    'yandex.com','aol.com','msn.com'
  ]);

function classificarEmail(email) {
    const dominio = (email.split('@')[1] || '').toLowerCase();
    const username = (email.split('@')[0] || '').toLowerCase();
    if (!dominio) return { tipo: null, dominio: null, empresa_id: null };

  if (!DOMINIOS_GENERICOS.has(dominio)) {
        return { tipo: 'corporativo', dominio, empresa_id: null };
  }

  const dotIdx = username.lastIndexOf('.');
    if (dotIdx > 0) {
          const empresaId = username.substring(dotIdx + 1);
          if (empresaId.length >= 3) {
                  return { tipo: 'corporativo_username', dominio, empresa_id: empresaId, dominio_empresa: empresaId + '@' + dominio };
          }
    }

  return { tipo: 'pessoal', dominio, empresa_id: null };
}

// ------------------------------------------------------------------
// Sessão: passe assinado (HMAC) emitido no login e exigido em toda rota /api
// que não esteja em ROTAS_PUBLICAS. A conta vem sempre da sessão, nunca do client.
// ------------------------------------------------------------------
const SESSAO_SEGREDO = process.env.SESSION_SECRET ||
    crypto.createHmac('sha256', SUPABASE_KEY || crypto.randomBytes(32)).update('gridflow-sessao-v1').digest('hex');
const SESSAO_DURACAO = 30 * 24 * 60 * 60 * 1000;
const SESSAO_ADM_DURACAO = 12 * 60 * 60 * 1000;
const ROTAS_PUBLICAS = new Set([
    '/api/health', '/api/auth/registrar', '/api/auth/login', '/api/auth/esqueci-senha',
    '/api/auth/sincronizar-senha', '/api/admin/login',
    '/api/admin/dados' // confere o próprio passe (x-admin-key)
]);

function iguaisSeguro(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function assinar(texto) {
    return crypto.createHmac('sha256', SESSAO_SEGREDO).update(texto).digest('base64url');
}
function criarPasse(dados, duracao) {
    const corpo = Buffer.from(JSON.stringify({ ...dados, exp: Date.now() + duracao })).toString('base64url');
    return corpo + '.' + assinar(corpo);
}
function lerPasse(passe, tipo) {
    const [corpo, assinatura] = String(passe || '').split('.');
    if (!corpo || !assinatura || !iguaisSeguro(assinatura, assinar(corpo))) return null;
    try {
        const dados = JSON.parse(Buffer.from(corpo, 'base64url').toString());
        return dados.tipo === tipo && dados.exp > Date.now() ? dados : null;
    } catch { return null; }
}
// Muda quando a senha muda, derrubando as sessões antigas
function marcaSenha(senhaHash) {
    return assinar('senha:' + senhaHash).slice(0, 16);
}
function criarPasseColaborador(id, senhaHash) {
    return criarPasse({ tipo: 'col', id, s: marcaSenha(senhaHash) }, SESSAO_DURACAO);
}

const colaboradoresCache = new Map(); // id -> { ate, colab } — evita 1 consulta extra por requisição
async function autenticar(req) {
    const passe = lerPasse((req.headers['authorization'] || '').replace(/^Bearer /, ''), 'col');
    if (!passe) return null;
    let item = colaboradoresCache.get(passe.id);
    if (!item || item.ate < Date.now()) {
        const r = await sbFetch('colaboradores?id=eq.' + passe.id + '&ativo=eq.1&select=id,nome,email,conta_id,admin_conta,senha_hash,setor,setores,encarregado,setores_acompanha');
        if (r.status >= 400) throw new Error('Falha ao consultar colaborador');
        item = { ate: Date.now() + 30000, colab: r.body && r.body[0] };
        colaboradoresCache.set(passe.id, item);
    }
    const c = item.colab;
    return c && c.conta_id && iguaisSeguro(passe.s, marcaSenha(c.senha_hash)) ? c : null;
}

const donosCache = new Map(); // "tabela:id" -> conta_id (a conta de um registro não muda)
async function pertenceAConta(tabela, id, contaId) {
    if (!/^\d+$/.test(String(id))) return false;
    const chave = tabela + ':' + id;
    if (!donosCache.has(chave)) {
        const r = await sbFetch(tabela + '?id=eq.' + id + '&select=conta_id');
        if (r.status >= 400) throw new Error('Falha ao consultar ' + tabela);
        if (!r.body || !r.body[0]) return false;
        if (donosCache.size > 5000) donosCache.clear();
        donosCache.set(chave, r.body[0].conta_id);
    }
    return donosCache.get(chave) === contaId;
}

// Confere se todo registro citado na URL, na query e no corpo é da conta logada
const CAMPOS_REFERENCIA = {
    empresa_id: 'empresas', matriz_id: 'empresas', atividade_id: 'atividades',
    colaborador_id: 'colaboradores', template_id: 'templates_email'
};
async function acessoPermitido(req, pathname, query, contaId) {
    const refs = [];
    const m = pathname.match(/^\/api\/(empresas|atividades|colaboradores|historico)\/(\d+)(?:\/(empresas|atividades)\/(\d+))?/);
    if (m) {
        refs.push([m[1], m[2]]);
        if (m[3]) refs.push([m[3], m[4]]);
    }
    if (query.empresa_id) refs.push(['empresas', query.empresa_id]);
    if (pathname === '/api/notas' && query.id) refs.push(['notas', query.id]);
    if (req.method !== 'GET') {
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
        for (const [campo, tabela] of Object.entries(CAMPOS_REFERENCIA)) {
            if (body[campo]) refs.push([tabela, body[campo]]);
        }
        if (pathname === '/api/notas' && req.method === 'PUT') refs.push(['notas', body.id]);
        else delete body.id;
        if ('conta_id' in body) body.conta_id = contaId;
    }
    for (const [tabela, id] of refs) {
        if (!(await pertenceAConta(tabela, id, contaId))) return false;
    }
    return true;
}

// Normaliza os dados de colaborador vindos do client. Devolve mensagem de erro ou null.
async function prepararColaborador(body, idAtual) {
    delete body.senha_hash;
    if (body.senha) body.senha_hash = hashSenha(body.senha);
    delete body.senha;
    if (body.ativo !== undefined) body.ativo = body.ativo ? 1 : 0;
    if (body.encarregado !== undefined) body.encarregado = body.encarregado ? 1 : 0;
    for (const campo of ['setores', 'setores_acompanha']) {
        if (body[campo] === undefined) continue;
        const l = [...new Set(listaSetores(body[campo]))];
        body[campo] = l.length ? l : null;
    }
    // A coluna antiga acompanha o primeiro setor, para quem ainda lê só ela
    if (body.setores !== undefined) body.setor = body.setores ? body.setores[0] : null;
    if (body.email) {
        body.email = String(body.email).toLowerCase().trim();
        // O login identifica a pessoa só pelo email, então ele não pode se repetir
        const r = await sbFetch('colaboradores?email=eq.' + encodeURIComponent(body.email) + '&select=id');
        if (r.status >= 400) return 'Não foi possível validar o email. Tente novamente.';
        if ((r.body || []).some(c => String(c.id) !== String(idAtual))) return 'Este email já está cadastrado';
    }
    return null;
}

// ------------------------------------------------------------------
// Helpers HTTP
// ------------------------------------------------------------------
function readBody(req) {
    if (!req._corpo) req._corpo = new Promise((resolve, reject) => {
          let data = '';
          req.setEncoding('utf8'); // junta os pedaços sem quebrar acentos (ç, õ...) que caem na divisa
          req.on('data', c => data += c);
          req.on('end', () => {
                  try { resolve(JSON.parse(data || '{}')); }
                  catch { resolve({}); }
          });
          req.on('error', reject);
    });
    return req._corpo;
}

function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    });
    res.end(body);
}

function serveFile(res, filePath) {
    fs.readFile(filePath, (err, data) => {
          if (err) { res.writeHead(404); res.end('Not found'); return; }
          const ext = path.extname(filePath).toLowerCase();
          const types = {
                  '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8',
                  '.css':'text/css; charset=utf-8',
                  '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg',
                  '.ico':'image/x-icon', '.svg':'image/svg+xml'
          };
          res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
          res.end(data);
    });
}

// ------------------------------------------------------------------
// Servidor principal
// ------------------------------------------------------------------
const rotasTempo = criarRotasTempo({ sbFetch, readBody, sendJson });
const rotasFixadas = criarRotasFixadas({ sbFetch, readBody, sendJson });
const setoresConta = criarSetores({ sbFetch });
const modeloPadrao = criarModeloPadrao({ sbFetch });

// empresa_id -> { atividade_id -> habilitada }
function agruparHabilitacoes(eas) {
    const mapa = {};
    eas.forEach(ea => { (mapa[ea.empresa_id] ||= {})[ea.atividade_id] = ea.habilitada; });
    return mapa;
}

// Progresso de uma empresa no período: só conta as atividades habilitadas, dos setores que a
// empresa contrata e que a visão alcança; por_setor separa o mesmo resultado por setor
function calcularEmpresa(emp, ativs, eaMap = {}, eHist, grupos, visao) {
    const atvsHab = ativs.filter(a => eaMap[a.id] !== 0 && setoresConta.atividadeConta(a, emp, grupos, visao));
    const ids = new Set(atvsHab.map(a => a.id));
    const okIds = new Set(eHist.filter(h => h.status === 'OK' && ids.has(h.atividade_id)).map(h => h.atividade_id));
    const naIds = new Set(eHist.filter(h => h.status === 'Não Aplicável' && ids.has(h.atividade_id)).map(h => h.atividade_id));
    const feita = a => okIds.has(a.id) || naIds.has(a.id);
    const total = atvsHab.length, concluidas = atvsHab.filter(feita).length;
    const por_setor = {};
    atvsHab.forEach(a => {
        const s = por_setor[setoresConta.setorDaAtividade(a, grupos).nome] ||= { total: 0, concluidas: 0 };
        s.total++; if (feita(a)) s.concluidas++;
    });
    return {
        empresa: { id: emp.id, nome: emp.nome, codigo_interno: emp.codigo_interno || '', regime_tributario: emp.regime_tributario || '', setores: listaSetores(emp.setores) },
        total, ok: okIds.size, nao_aplicavel: naIds.size, concluidas,
        pct: total > 0 ? Math.round((concluidas / total) * 100) : 0,
        pendentes: total - concluidas,
        pendentes_lista: atvsHab.filter(a => !feita(a)).map(a => ({ id: a.id, nome: a.nome, grupo: a.grupo || 'Geral' })),
        por_setor
    };
}

const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
          res.writeHead(204, {
                  'Access-Control-Allow-Origin': '*',
                  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
          });
          res.end(); return;
    }

                                   const parsed = url.parse(req.url, true);
    const pathname = parsed.pathname;
    const method = req.method;
    let contaId = null, sessao = null;

  if (pathname === '/api/health') return sendJson(res, 200, { ok: true });

  if (pathname.startsWith('/api/') && !ROTAS_PUBLICAS.has(pathname)) {
        try {
                  sessao = await autenticar(req);
                  if (!sessao) return sendJson(res, 401, { erro: 'Sua sessão expirou. Entre novamente.' });
                  contaId = sessao.conta_id;
                  if (!(await acessoPermitido(req, pathname, parsed.query, contaId)))
                            return sendJson(res, 404, { erro: 'Registro não encontrado' });
        } catch (e) {
                  console.error('[Sessão] Falha ao validar acesso:', e.message);
                  return sendJson(res, 503, { erro: 'Serviço indisponível. Tente novamente em instantes.' });
        }
  }

  if (sessao && await rotasTempo(req, res, pathname, parsed.query, sessao)) return;
  if (sessao && await rotasFixadas(req, res, pathname, sessao)) return;

                                   // ================================================================
                                   // AUTH: Registrar nova conta
                                   // ================================================================
                                   if (pathname === '/api/auth/registrar' && method === 'POST') {
                                         const body = await readBody(req);
                                         const { email, senha, nome, nome_empresa } = body;

      if (!email || !senha || !nome || !nome_empresa)
              return sendJson(res, 400, { erro: 'Campos obrigatórios: email, senha, nome, nome_empresa' });
                                         if (senha.length < 6)
                                                 return sendJson(res, 400, { erro: 'Senha deve ter pelo menos 6 caracteres' });

      const emailLower = email.toLowerCase().trim();
                                         const email_info = classificarEmail(emailLower);
                                         const {tipo, dominio, empresa_id, dominio_empresa} = email_info;
                                         if (!tipo) return sendJson(res, 400, { erro: 'Email inválido' });

      const emailCheck = await sbFetch('colaboradores?email=eq.' + encodeURIComponent(emailLower) + '&select=id');
                                         if (emailCheck.body && emailCheck.body.length > 0)
                                                 return sendJson(res, 409, { erro: 'Este email já está cadastrado' });

      let contaIdNova;

      if (tipo === 'corporativo' || tipo === 'corporativo_username') {
              const chaveAgrupamento = tipo === 'corporativo_username' ? dominio_empresa : dominio;

                                           const dominioCheck = await sbFetch('contas?dominio=eq.' + encodeURIComponent(chaveAgrupamento) + '&select=id');
              if (dominioCheck.body && dominioCheck.body.length > 0) {
                        // O email não é verificado aqui: entrar sozinho em conta existente daria acesso aos dados dela
                        return sendJson(res, 403, { erro: 'Sua empresa já tem conta no GridFlow. Peça ao administrador para cadastrar você em Colaboradores.' });
              } else {
                        const nomeEmpresaFinal = (nome_empresa && nome_empresa.trim()) ? nome_empresa : (empresa_id || dominio);
                        const novaConta = await sbFetch('contas', {
                                    method:'POST',
                                    body:{ tipo:'corporativo', dominio:chaveAgrupamento, nome_empresa:nomeEmpresaFinal, plano:'gratuito' },
                                    prefer:'return=representation'
                        });
                        if (!novaConta.body || !novaConta.body[0])
                                    return sendJson(res, 500, { erro:'Erro ao criar conta corporativa' });
                        contaIdNova = novaConta.body[0].id;
              }
      } else {
              const novaConta = await sbFetch('contas', {
                        method:'POST',
                        body:{ tipo:'pessoal', email_dono:emailLower, nome_empresa, plano:'gratuito' },
                        prefer:'return=representation'
              });
              if (!novaConta.body || !novaConta.body[0])
                        return sendJson(res, 500, { erro:'Erro ao criar conta' });
              contaIdNova = novaConta.body[0].id;
      }

      const novoColab = await sbFetch('colaboradores', {
              method: 'POST',
              body: {
                        nome, email: emailLower,
                        senha_hash: hashSenha(senha),
                        conta_id: contaIdNova,
                        admin_conta: 1, ativo: 1,
                        funcao: 'Administrador'
              },
              prefer: 'return=representation'
      });

      if (!novoColab.body || !novoColab.body[0])
              return sendJson(res, 500, { erro: 'Erro ao criar colaborador' });

      const colab = novoColab.body[0];
      // Conta nova já começa com as atividades padrão de cada setor; se falhar, a conta fica criada assim mesmo
      try { await modeloPadrao.aplicarTudo(contaIdNova); }
      catch (e) { console.error('[Modelo padrão] Falha ao preparar a conta', contaIdNova, '-', e.message); }
                                         return sendJson(res, 201, {
                                                 ok: true,
                                                 mensagem: 'Conta criada com sucesso!',
                                                 tipo_conta: tipo,
                                                 conta_id: contaIdNova,
                                                 colaborador: { id: colab.id, nome: colab.nome, email: colab.email, admin: colab.admin_conta }
                                         });
                                   }

                                   // ================================================================
                                   // AUTH: Login
                                   // ================================================================
                                   if (pathname === '/api/auth/login' && method === 'POST') {
                                         const body = await readBody(req);
                                         const { email, senha } = body;

      if (!email || !senha)
              return sendJson(res, 400, { erro: 'Email e senha são obrigatórios' });

      const emailLower = email.toLowerCase().trim();
                                         const senhaHash = hashSenha(senha);

      const result = await sbFetch(
              'colaboradores?email=eq.' + encodeURIComponent(emailLower) +
              '&senha_hash=eq.' + encodeURIComponent(senhaHash) +
              '&ativo=eq.1&select=id,nome,email,funcao,foto,conta_id,admin_conta,setor,setores,encarregado,setores_acompanha'
            );

      if (!result.body || result.body.length === 0)
              return sendJson(res, 401, { erro: 'Email ou senha inválidos' });

      const colab = result.body[0];
                                         const contaResult = await sbFetch('contas?id=eq.' + colab.conta_id + '&select=id,tipo,nome_empresa,plano,dominio');
                                         const conta = contaResult.body && contaResult.body[0];

      let empresas = [];
                                         let atividades = [];
                                         let historico = [];
                                         let colaboradoresDaConta = [];

      if (conta && conta.tipo === 'corporativo') {
              // Para conta corporativa, carrega empresas, atividades, histórico e colaboradores da mesma conta
                                           const empresasResult = await sbFetch('empresas?conta_id=eq.' + colab.conta_id + '&order=razao_social.asc&select=id,razao_social');
              empresas = empresasResult.body || [];

                                           const atividadesResult = await sbFetch('atividades?conta_id=eq.' + colab.conta_id + '&order=nome.asc&select=id,nome');
              atividades = atividadesResult.body || [];

                                           const historicoResult = await sbFetch('historico?conta_id=eq.' + colab.conta_id + '&order=data.desc&limit=50&select=id,data,evento');
              historico = historicoResult.body || [];

                                           const colabsResult = await sbFetch(
                                                     'colaboradores?conta_id=eq.' + colab.conta_id + '&ativo=eq.1&select=id,nome,email,funcao,foto,admin_conta'
                                                   );
              colaboradoresDaConta = colabsResult.body || [];
      } else if (conta && conta.tipo === 'pessoal') {
              // Para conta pessoal, lista colaboradores da mesma conta
                                           const colabsResult = await sbFetch(
                                                     'colaboradores?conta_id=eq.' + colab.conta_id + '&ativo=eq.1&select=id,nome,email,funcao,foto,admin_conta'
                                                   );
              colaboradoresDaConta = colabsResult.body || [];
      }

      return sendJson(res, 200, {
              ok: true,
              token: criarPasseColaborador(colab.id, senhaHash),
              colaborador: {
                        id: colab.id, nome: colab.nome, email: colab.email,
                        funcao: colab.funcao, foto: colab.foto, admin: colab.admin_conta, setor: colab.setor || null,
                        setores: setoresDe(colab), encarregado: colab.encarregado ? 1 : 0, setores_acompanha: listaSetores(colab.setores_acompanha)
              },
              conta: {
                        id: conta.id, tipo: conta.tipo, nome_empresa: conta.nome_empresa,
                        plano: conta.plano
              },
              empresas: empresas,
              atividades: atividades,
              historico: historico,
              colaboradores_conta: colaboradoresDaConta
      });
                                   }

                                   // ================================================================
                                   // AUTH: Selecionar perfil (conta pessoal)
                                   // ================================================================
                                   if (pathname === '/api/auth/selecionar-perfil' && method === 'POST') {
                                         const body = await readBody(req);
                                         const { conta_id, colaborador_id } = body;
                                         const result = await sbFetch(
                                                 'colaboradores?id=eq.' + colaborador_id + '&conta_id=eq.' + conta_id + '&ativo=eq.1&select=id,nome,funcao,foto,admin_conta,setor'
                                               );
                                         if (!result.body || result.body.length === 0)
                                                 return sendJson(res, 404, { erro: 'Colaborador não encontrado' });
                                         return sendJson(res, 200, { ok: true, colaborador: result.body[0] });
                                   }

                                   // ================================================================
                                   // AUTH: Convidar colaborador para conta pessoal
                                   // ================================================================
                                   if (pathname === '/api/auth/convidar-colaborador' && method === 'POST') {
                                         const body = await readBody(req);
                                         const {email, nome, senha, funcao} = body;
        if (!sessao.admin_conta) return sendJson(res, 403, { erro: 'Apenas administradores podem cadastrar colaboradores' });

      if (!email || !nome || !senha) return sendJson(res, 400, { erro:'email, nome e senha sao obrigatorios' });
                                         if (senha.length < 6) return sendJson(res, 400, { erro:'Senha deve ter pelo menos 6 caracteres' });

      if (!contaId) return sendJson(res, 400, { erro:'X-Conta-ID necessario' });
                                         const contaCheck = await sbFetch('contas?id=eq.' + contaId + "&tipo=eq.pessoal&select=id,email_dono,nome_empresa");
                                         if (!contaCheck.body || contaCheck.body.length === 0) return sendJson(res, 403, { erro:'Apenas contas pessoais podem convidar colaboradores por aqui' });

      const emailLower = email.toLowerCase().trim();
                                         const emailCheck = await sbFetch('colaboradores?email=eq.' + encodeURIComponent(emailLower) + '&conta_id=eq.' + contaId);
                                         if (emailCheck.body && emailCheck.body.length > 0) return sendJson(res, 409, { erro:'Este colaborador ja esta na sua conta' });

      const senhaHash = hashSenha(senha);
                                         const novoColab = await sbFetch('colaboradores', {
                                                 method:'POST',
                                                 body:{ nome, email:emailLower, senha_hash:senhaHash, conta_id:contaId, admin_conta:0, ativo:1, funcao:funcao||'Colaborador' },
                                                 prefer:'return=representation'
                                         });
                                         if (!novoColab.body || !novoColab.body[0]) return sendJson(res, 500, { erro:'Erro ao criar colaborador' });
                                         return sendJson(res, 201, { ok:true, colaborador:{ id:novoColab.body[0].id, nome, email:emailLower, funcao:funcao||'Colaborador' } });
                                   }

                                   // ================================================================
                                   // AUTH: Esqueci minha senha — dispara email de recuperação via Supabase Auth
                                   // (o envio sai dos servidores do Supabase, não do Render, que bloqueia SMTP direto)
                                   // ================================================================
                                   if (pathname === '/api/auth/esqueci-senha' && method === 'POST') {
                                         const body = await readBody(req);
                                         const { email } = body;
                                         if (!email) return sendJson(res, 400, { erro: 'Informe o email' });

                                         const emailLower = email.toLowerCase().trim();
                                         const check = await sbFetch('colaboradores?email=eq.' + encodeURIComponent(emailLower) + '&ativo=eq.1&select=id,nome');
                                         if (!check.body || check.body.length === 0)
                                               return sendJson(res, 200, { ok: true }); // não revelar se email existe

                                         // Garante uma conta-sombra no Supabase Auth (idempotente: 422 = já existe, segue normal)
                                         const criacao = await sbAuthFetch('/admin/users', {
                                               method: 'POST',
                                               body: { email: emailLower, password: crypto.randomBytes(24).toString('hex'), email_confirm: true }
                                         });
                                         const criadoOuJaExiste = (criacao.status >= 200 && criacao.status < 300) || criacao.status === 422;
                                         if (!criadoOuJaExiste) {
                                               console.error('[Reset Senha] Falha ao criar conta-sombra no Supabase Auth para', emailLower, '- status', criacao.status, ':', JSON.stringify(criacao.body));
                                               return sendJson(res, 500, { erro: 'Não foi possível enviar o email. Tente novamente.' });
                                         }

                                         const recover = await sbAuthFetch('/recover?redirect_to=' + encodeURIComponent(PASSWORD_RESET_REDIRECT_URL), {
                                               method: 'POST',
                                               body: { email: emailLower }
                                         });
                                         if (recover.status >= 400) {
                                               console.error('[Reset Senha] Falha ao disparar email de recuperação para', emailLower, '- status', recover.status, ':', JSON.stringify(recover.body));
                                               return sendJson(res, 500, { erro: 'Não foi possível enviar o email. Tente novamente.' });
                                         }

                                         return sendJson(res, 200, { ok: true });
                                   }

                                   // ================================================================
                                   // AUTH: Sincronizar senha — chamado após o usuário definir a nova senha
                                   // na página de callback do Supabase (valida o token, nunca confia no email do client)
                                   // ================================================================
                                   if (pathname === '/api/auth/sincronizar-senha' && method === 'POST') {
                                         const body = await readBody(req);
                                         const { access_token, nova_senha } = body;
                                         if (!access_token || !nova_senha)
                                               return sendJson(res, 400, { erro: 'access_token e nova_senha são obrigatórios' });
                                         if (nova_senha.length < 6)
                                               return sendJson(res, 400, { erro: 'A senha deve ter pelo menos 6 caracteres' });

                                         const userResp = await sbAuthFetch('/user', { headers: { 'Authorization': 'Bearer ' + access_token } });
                                         if (userResp.status >= 400 || !userResp.body || !userResp.body.email)
                                               return sendJson(res, 401, { erro: 'Link expirado ou inválido. Solicite um novo.' });

                                         const emailLower = userResp.body.email.toLowerCase().trim();
                                         // Sem filtro de conta_id: replica o comportamento do login atual, que também casa só por email
                                         const upd = await sbFetch('colaboradores?email=eq.' + encodeURIComponent(emailLower), {
                                               method: 'PATCH',
                                               body: { senha_hash: hashSenha(nova_senha) }
                                         });

                                         colaboradoresCache.clear();
                                         if (upd.status >= 400)
                                               return sendJson(res, 500, { erro: 'Erro ao atualizar a senha. Tente novamente.' });

                                         return sendJson(res, 200, { ok: true });
                                   }

                                   // ================================================================
                                   // COLABORADORES
                                   // ================================================================
                                   if (pathname === '/api/colaboradores' && method === 'GET') {
                                         const q = contaId
                                           ? 'colaboradores?conta_id=eq.' + contaId + '&select=id,nome,funcao,foto,ativo,email,admin_conta,setor,setores,encarregado,setores_acompanha&order=nome.asc'
                                                 : 'colaboradores?select=id,nome,funcao,foto,ativo,email,admin_conta,setor,setores,encarregado,setores_acompanha&order=nome.asc';
                                         const r = await sbFetch(q);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/colaboradores' && method === 'POST') {
                                         if (!sessao.admin_conta) return sendJson(res, 403, { erro: 'Apenas administradores podem cadastrar colaboradores' });
                                         const body = await readBody(req);
                                         const erroColab = await prepararColaborador(body, null);
                                         if (erroColab) return sendJson(res, 409, { erro: erroColab });
                                         body.conta_id = contaId;
                                         body.ativo = 1;
                                         const r = await sbFetch('colaboradores', { method: 'POST', body, prefer: 'return=representation' });
                                         if (r.status >= 400) return sendJson(res, 400, { erro: (r.body && r.body.message) || 'Erro ao salvar colaborador' });
                                         const { senha_hash, ...novo } = (r.body && r.body[0]) || {};
                                         return sendJson(res, 201, novo);
                                   }

                                   const colEmpresasMatch = pathname.match(/^\/api\/colaboradores\/(\d+)\/empresas$/);
    if (colEmpresasMatch) {
          const colId = colEmpresasMatch[1];
          if (method === 'GET') {
                  const ceR = await sbFetch('colaborador_empresas?colaborador_id=eq.' + colId + '&select=empresa_id');
                  const empIds = (ceR.body || []).map(ce => ce.empresa_id);
                  if (!empIds.length) return sendJson(res, 200, []);
                  const q = contaId
                        ? 'empresas?id=in.(' + empIds.join(',') + ')&conta_id=eq.' + contaId + '&ativo=eq.1&order=nome.asc&select=id,nome,codigo_interno,cnpj'
                        : 'empresas?id=in.(' + empIds.join(',') + ')&ativo=eq.1&order=nome.asc&select=id,nome,codigo_interno,cnpj';
                  const empR = await sbFetch(q);
                  return sendJson(res, 200, empR.body || []);
          }
          if (method === 'POST') {
                  const body = await readBody(req);
                  const { empresa_id } = body;
                  if (!empresa_id) return sendJson(res, 400, { erro: 'empresa_id obrigatório' });
                  const existing = await sbFetch('colaborador_empresas?colaborador_id=eq.' + colId + '&empresa_id=eq.' + empresa_id);
                  if (existing.body && existing.body.length > 0) return sendJson(res, 200, { ok: true });
                  await sbFetch('colaborador_empresas', { method: 'POST', body: { colaborador_id: parseInt(colId), empresa_id: parseInt(empresa_id) }, prefer: 'return=representation' });
                  return sendJson(res, 201, { ok: true });
          }
    }

    const colEmpresaItemMatch = pathname.match(/^\/api\/colaboradores\/(\d+)\/empresas\/(\d+)$/);
    if (colEmpresaItemMatch) {
          const colId = colEmpresaItemMatch[1];
          const empId = colEmpresaItemMatch[2];
          if (method === 'DELETE') {
                  await sbFetch('colaborador_empresas?colaborador_id=eq.' + colId + '&empresa_id=eq.' + empId, { method: 'DELETE' });
                  return sendJson(res, 200, { ok: true });
          }
    }

                                   const colaboradorMatch = pathname.match(/^\/api\/colaboradores\/(\d+)$/);
    if (colaboradorMatch) {
          const id = colaboradorMatch[1];
          if (method === 'GET') {
                  const r = await sbFetch('colaboradores?id=eq.' + id + '&select=id,nome,email,funcao,foto,admin_conta,conta_id,ativo,setor,setores,encarregado,setores_acompanha');
                  if (!r.body || !r.body[0]) return sendJson(res, 404, { erro: 'Não encontrado' });
                  const col = r.body[0];
                  const ceR = await sbFetch('colaborador_empresas?colaborador_id=eq.' + id + '&select=empresa_id');
                  const empIds = (ceR.body || []).map(ce => ce.empresa_id);
                  let empresas = [];
                  if (empIds.length) {
                        const empR = await sbFetch('empresas?id=in.(' + empIds.join(',') + ')&ativo=eq.1&order=nome.asc');
                        empresas = empR.body || [];
                  }
                  return sendJson(res, 200, { ...col, admin: col.admin_conta, setores: setoresDe(col), setores_acompanha: listaSetores(col.setores_acompanha), empresas });
          }
          if (method === 'PUT' || method === 'PATCH') {
                  const body = await readBody(req);
                  if (!sessao.admin_conta && String(sessao.id) !== id)
                          return sendJson(res, 403, { erro: 'Apenas administradores podem alterar outros colaboradores' });
                  if (body.admin !== undefined && body.admin_conta === undefined) {
                        body.admin_conta = body.admin ? 1 : 0; delete body.admin;
                  }
                  // Quem não é administrador edita o próprio perfil, mas não as permissões nem o email de login
                  if (!sessao.admin_conta) { delete body.admin_conta; delete body.ativo; delete body.email; delete body.setor; delete body.setores; delete body.encarregado; delete body.setores_acompanha; }
                  const erroColab = await prepararColaborador(body, id);
                  if (erroColab) return sendJson(res, 409, { erro: erroColab });
                  const r = await sbFetch('colaboradores?id=eq.' + id, { method: 'PATCH', body, prefer: 'return=minimal' });
                  colaboradoresCache.clear();
                  if (r.status >= 400) return sendJson(res, 400, { erro: (r.body && r.body.message) || 'Erro ao salvar colaborador' });
                  return sendJson(res, 200, { ok: true });
          }
          if (method === 'DELETE') {
                  if (!sessao.admin_conta) return sendJson(res, 403, { erro: 'Apenas administradores podem desativar colaboradores' });
                  await sbFetch('colaboradores?id=eq.' + id, { method: 'PATCH', body: { ativo: 0 } });
                  colaboradoresCache.clear();
                  return sendJson(res, 200, { ok: true });
          }
    }

                                   // ================================================================
                                   // EMPRESAS
                                   // ================================================================
                                   if (pathname === '/api/empresas' && method === 'GET') {
                                         const search = parsed.query.search;
                                         let q = contaId ? 'empresas?conta_id=eq.' + contaId + '&ativo=eq.1' : 'empresas?ativo=eq.1';
                                         if (search) {
                                               const pat = encodeURIComponent('%' + search.trim() + '%');
                                               q += '&or=(nome.ilike.' + pat + ',cnpj.ilike.' + pat + ',codigo_interno.ilike.' + pat + ')&limit=20';
                                         }
                                         q += '&order=nome.asc';
                                         const r = await sbFetch(q);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/empresas/todas' && method === 'GET') {
                                         // Não filtra por "ativo": esta lista alimenta o Gerenciador de Empresas,
                                         // que precisa exibir também as empresas desativadas (registro mantido)
                                         const q = contaId
                                           ? 'empresas?conta_id=eq.' + contaId + '&order=nome.asc'
                                                 : 'empresas?order=nome.asc';
                                         const r = await sbFetch(q);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/empresas' && method === 'POST') {
                                         const body = await readBody(req);
                                         if (contaId) body.conta_id = contaId;
                                         body.ativo = 1;
                                         if (body.com_movimento !== undefined) body.com_movimento = body.com_movimento ? 1 : 0;
                                         if (body.setores !== undefined) body.setores = listaSetores(body.setores).length ? [...new Set(listaSetores(body.setores))] : null;
                                         const r = await sbFetch('empresas', { method: 'POST', body, prefer: 'return=representation' });
                                         if (r.status >= 400) return sendJson(res, 400, { erro: (r.body && (r.body.message || r.body.details)) || 'Erro ao salvar empresa' });
                                         return sendJson(res, 201, r.body && r.body[0] ? r.body[0] : {});
                                   }

                                   const empresaMatch = pathname.match(/^\/api\/empresas\/(\d+)$/);
    if (empresaMatch) {
          const id = empresaMatch[1];
          if (method === 'GET') {
                  const r = await sbFetch('empresas?id=eq.' + id + '&select=*');
                  if (!r.body || !r.body[0]) return sendJson(res, 404, { erro: 'Não encontrado' });
                  return sendJson(res, 200, r.body[0]);
          }
          if (method === 'PUT' || method === 'PATCH') {
                  const body = await readBody(req);
                  if (body.setores !== undefined) body.setores = listaSetores(body.setores).length ? [...new Set(listaSetores(body.setores))] : null;
                  const r = await sbFetch('empresas?id=eq.' + id, { method: 'PATCH', body });
                  if (r.status >= 400) {
                        console.error('[Empresas] Falha ao atualizar empresa', id, '-', JSON.stringify(r.body));
                        return sendJson(res, 400, { erro: (r.body && (r.body.message || r.body.details)) || 'Erro ao salvar empresa' });
                  }
                  return sendJson(res, 200, { ok: true });
          }
          if (method === 'DELETE') {
                  await sbFetch('empresas?id=eq.' + id, { method: 'PATCH', body: { ativo: 0 } });
                  return sendJson(res, 200, { ok: true });
          }
    }

                                   // ================================================================
                                   // CONFIG DA CONTA (setores, prazos de grupo, exceções por regime)
                                   // ================================================================
                                   const CONFIG_CHAVES = ['grupos', 'atv_regimes', 'setores'];
                                   if (pathname === '/api/config' && method === 'GET') {
                                         const r = await sbFetch('conta_config?conta_id=eq.' + (contaId || 0) + '&select=chave,valor');
                                         if (r.status >= 400) {
                                               console.error('[Config] Falha ao carregar config -', JSON.stringify(r.body));
                                               return sendJson(res, 500, { erro: (r.body && r.body.message) || 'Erro ao carregar configurações' });
                                         }
                                         const cfg = {};
                                         (r.body || []).forEach(row => { if (CONFIG_CHAVES.includes(row.chave)) cfg[row.chave] = row.valor; });
                                         return sendJson(res, 200, cfg);
                                   }

                                   const configMatch = pathname.match(/^\/api\/config\/([a-z_]+)$/);
                                   if (configMatch && method === 'PUT') {
                                         const chave = configMatch[1];
                                         if (!CONFIG_CHAVES.includes(chave)) return sendJson(res, 400, { erro: 'Chave inválida' });
                                         const body = await readBody(req);
                                         if (body.valor === undefined) return sendJson(res, 400, { erro: 'valor obrigatório' });
                                         const r = await sbFetch('conta_config?on_conflict=conta_id,chave', {
                                               method: 'POST',
                                               body: { conta_id: contaId || 0, chave, valor: body.valor, atualizado_em: new Date().toISOString() },
                                               prefer: 'resolution=merge-duplicates,return=minimal'
                                         });
                                         if (r.status >= 400) {
                                               console.error('[Config] Falha ao salvar', chave, '-', JSON.stringify(r.body));
                                               return sendJson(res, 400, { erro: (r.body && r.body.message) || 'Erro ao salvar configuração' });
                                         }
                                         return sendJson(res, 200, { ok: true });
                                   }

                                   // ================================================================
                                   // MODELO PADRÃO (atividades sugeridas de cada setor)
                                   // ================================================================
                                   if (pathname === '/api/modelo-padrao' && method === 'GET') {
                                         return sendJson(res, 200, modeloPadrao.resumo());
                                   }

                                   if (pathname === '/api/modelo-padrao/aplicar' && method === 'POST') {
                                         if (!sessao.admin_conta) return sendJson(res, 403, { erro: 'Apenas administradores podem carregar as atividades padrão' });
                                         const body = await readBody(req);
                                         try {
                                               const r = await modeloPadrao.aplicar(contaId, body.setor);
                                               if (!r) return sendJson(res, 404, { erro: 'Não há atividades padrão para este setor' });
                                               return sendJson(res, 200, r);
                                         } catch (e) {
                                               console.error('[Modelo padrão] Falha ao aplicar', body.setor, '-', e.message);
                                               return sendJson(res, 500, { erro: 'Não foi possível carregar as atividades padrão: ' + e.message });
                                         }
                                   }

                                   // ================================================================
                                   // ATIVIDADES
                                   // ================================================================
                                   if (pathname === '/api/atividades' && method === 'GET') {
                                         const q = contaId
                                           ? 'atividades?conta_id=eq.' + contaId + '&order=nome.asc'
                                                 : 'atividades?order=nome.asc';
                                         const r = await sbFetch(q);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/atividades' && method === 'POST') {
                                         const body = await readBody(req);
                                         if (contaId) body.conta_id = contaId;
                                         const r = await sbFetch('atividades', { method: 'POST', body, prefer: 'return=representation' });
                                         return sendJson(res, 201, r.body && r.body[0] ? r.body[0] : {});
                                   }

                                   const atividadeMatch = pathname.match(/^\/api\/atividades\/(\d+)$/);
    if (atividadeMatch) {
          const id = atividadeMatch[1];
          if (method === 'PUT' || method === 'PATCH') {
                  const body = await readBody(req);
                  if (body.ativo !== undefined) body.ativo = body.ativo ? 1 : 0;
                  const r = await sbFetch('atividades?id=eq.' + id, { method: 'PATCH', body });
                  if (r.status >= 400) {
                        console.error('[Atividades] Falha ao atualizar atividade', id, '-', JSON.stringify(r.body));
                        return sendJson(res, 400, { erro: (r.body && (r.body.message || r.body.details)) || 'Erro ao salvar atividade' });
                  }
                  return sendJson(res, 200, { ok: true });
          }
          if (method === 'DELETE') {
                  const r = await sbFetch('atividades?id=eq.' + id, { method: 'DELETE' });
                  if (r.status >= 400) {
                        console.error('[Atividades] Falha ao excluir atividade', id, '-', JSON.stringify(r.body));
                        return sendJson(res, 400, { erro: (r.body && (r.body.message || r.body.details)) || 'Erro ao excluir atividade' });
                  }
                  return sendJson(res, 200, { ok: true });
          }
    }

                                   // ================================================================
                                   // EMPRESA-ATIVIDADES (checklist)
                                   // ================================================================
                                   if (pathname === '/api/empresa-atividades' && method === 'GET') {
                                         const { empresa_id } = parsed.query;
                                         if (!empresa_id) return sendJson(res, 400, { erro: 'empresa_id obrigatorio' });
                                         const r = await sbFetch('empresa_atividades?empresa_id=eq.' + empresa_id + '&order=ano.desc,mes.desc');
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/empresa-atividades' && method === 'POST') {
                                         const body = await readBody(req);
                                         const r = await sbFetch('empresa_atividades', { method: 'POST', body, prefer: 'return=representation' });
                                         return sendJson(res, 201, r.body && r.body[0] ? r.body[0] : {});
                                   }

                                   const empAtivMatch = pathname.match(/^\/api\/empresa-atividades\/(\d+)$/);
    if (empAtivMatch) {
          const id = empAtivMatch[1];
          if (method === 'PUT' || method === 'PATCH') {
                  const body = await readBody(req);
                  await sbFetch('empresa_atividades?id=eq.' + id, { method: 'PATCH', body });
                  return sendJson(res, 200, { ok: true });
          }
          if (method === 'DELETE') {
                  await sbFetch('empresa_atividades?id=eq.' + id, { method: 'DELETE' });
                  return sendJson(res, 200, { ok: true });
          }
    }

                                   // ================================================================
                                   // HISTÓRICO
                                   // ================================================================
                                   if (pathname === '/api/historico' && method === 'GET') {
                                         const { empresa_id, periodo, ano } = parsed.query;
                                         let q;
                                         if (empresa_id) {
                                               // Traz o nome da atividade junto: o histórico do Checklist mostra "—" sem ele
                                               q = 'historico?select=*,atividades(nome)&empresa_id=eq.' + empresa_id;
                                               if (periodo) q += '&periodo=eq.' + encodeURIComponent(periodo);
                                               else if (ano) q += '&periodo=like.' + encodeURIComponent('%/' + ano);
                                         } else {
                                               q = contaId ? 'historico?conta_id=eq.' + contaId + '&order=data.desc&limit=100' : 'historico?order=data.desc&limit=100';
                                         }
                                         // O ano de uma empresa passa de 1000 marcações com os 5 setores: lê tudo, em lotes
                                         const r = empresa_id ? await sbFetchTodos(q, 'data.desc,id.desc') : await sbFetch(q);
                                         const itens = Array.isArray(r.body) ? r.body.map(({ atividades, ...h }) =>
                                               atividades === undefined ? h : { ...h, atividade_nome: atividades?.nome || null }) : [];
                                         return sendJson(res, 200, itens);
                                   }

                                   if (pathname === '/api/historico' && method === 'POST') {
                                         const body = await readBody(req);
                                         if (contaId) body.conta_id = contaId;
                                         // Só liga a marcação ao relógio se ele ainda existir: a marcação nunca pode falhar por causa dele
                                         if (body.tempo_sessao_id) {
                                               const t = await sbFetch('tempo_sessoes?id=eq.' + (parseInt(body.tempo_sessao_id) || 0) + '&conta_id=eq.' + contaId + '&select=id');
                                               if (t.status >= 400 || !t.body || !t.body[0]) delete body.tempo_sessao_id;
                                         }
                                         if (!body.data) {
                                               const now = new Date();
                                               body.data = now.toLocaleDateString('pt-BR') + ' ' + now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
                                         }
                                         const r = await sbFetch('historico', { method: 'POST', body, prefer: 'return=representation' });
                                         return sendJson(res, 201, r.body && r.body[0] ? r.body[0] : {});
                                   }

                                   // ================================================================
                                   // EMPRESAS — rotas compostas
                                   // ================================================================
                                   const filiaisM = pathname.match(/^\/api\/empresas\/(\d+)\/filiais$/);
    if (filiaisM && method === 'GET') {
          const r = await sbFetch('empresas?matriz_id=eq.' + filiaisM[1] + '&ativo=eq.1&order=nome.asc');
          return sendJson(res, 200, r.body || []);
    }

                                   const empAtivListM = pathname.match(/^\/api\/empresas\/(\d+)\/atividades$/);
    if (empAtivListM) {
          const eId = empAtivListM[1];
          if (method === 'GET') {
                  const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                  const [ativsR, easR, empR, grupos] = await Promise.all([
                        sbFetch('atividades?ativo=eq.1' + cidQ + '&order=grupo.asc,nome.asc'),
                        sbFetch('empresa_atividades?empresa_id=eq.' + eId),
                        sbFetch('empresas?id=eq.' + eId + '&select=id,setores'),
                        setoresConta.gruposDaConta(contaId)
                  ]);
                  const emp = (empR.body && empR.body[0]) || {};
                  const eaMap = {};
                  (easR.body || []).forEach(ea => { eaMap[ea.atividade_id] = ea.habilitada; });
                  // ?todas=1: tela de habilitar atividades por empresa, que precisa ver tudo.
                  // Sem ele, só vem o que a empresa contrata e o que quem pediu pode ver.
                  const visao = parsed.query.todas ? null : visaoDe(sessao);
                  const lista = (ativsR.body || [])
                        .filter(a => parsed.query.todas || setoresConta.atividadeConta(a, emp, grupos, visao))
                        .map(a => ({
                              atividade_id: a.id, codigo: a.codigo || '', nome: a.nome,
                              descricao: a.descricao || '', grupo: a.grupo || 'Geral', ativo: a.ativo,
                              setor: setoresConta.setorDaAtividade(a, grupos).nome,
                              habilitada: eaMap[a.id] !== undefined ? eaMap[a.id] : 1
                        }));
                  return sendJson(res, 200, lista);
          }
    }

                                   const empAtivTogM = pathname.match(/^\/api\/empresas\/(\d+)\/atividades\/(\d+)$/);
    if (empAtivTogM && method === 'PUT') {
          const body = await readBody(req);
          const eId = parseInt(empAtivTogM[1]), aId = parseInt(empAtivTogM[2]);
          const hab = body.habilitada ? 1 : 0;
          await sbFetch('empresa_atividades?empresa_id=eq.' + eId + '&atividade_id=eq.' + aId,
                { method: 'PATCH', body: { habilitada: hab }, prefer: 'return=minimal' });
          const chk = await sbFetch('empresa_atividades?empresa_id=eq.' + eId + '&atividade_id=eq.' + aId + '&select=empresa_id');
          if (!chk.body || !chk.body[0]) {
                await sbFetch('empresa_atividades', { method: 'POST', body: { empresa_id: eId, atividade_id: aId, habilitada: hab }, prefer: 'return=minimal' });
          }
          return sendJson(res, 200, { ok: true });
    }

                                   const grpIntM = pathname.match(/^\/api\/empresas\/(\d+)\/grupos-integrados$/);
    if (grpIntM) {
          const empId = grpIntM[1];
          if (method === 'GET') {
                  const r = await sbFetch('config?id=eq.1&select=grupos_por_empresa');
                  const gpe = (r.body && r.body[0] && r.body[0].grupos_por_empresa) || {};
                  return sendJson(res, 200, gpe[empId] || []);
          }
          if (method === 'PUT') {
                  const body = await readBody(req);
                  const r = await sbFetch('config?id=eq.1&select=grupos_por_empresa');
                  const gpe = (r.body && r.body[0] && r.body[0].grupos_por_empresa) || {};
                  gpe[empId] = Array.isArray(body.grupos) ? body.grupos : [];
                  await sbFetch('config?id=eq.1', { method: 'PATCH', body: { grupos_por_empresa: gpe } });
                  return sendJson(res, 200, gpe[empId]);
          }
    }

                                   // ================================================================
                                   // HISTÓRICO — reset e delete individual
                                   // ================================================================
                                   if (pathname === '/api/historico/reset' && method === 'DELETE') {
                                         const body = await readBody(req);
                                         const empId = body.empresa_id, per = body.periodo || '';
                                         if (body.grupos && body.grupos.length) {
                                               const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                               const ativsR = await sbFetch('atividades?grupo=in.(' + body.grupos.map(g => '"' + g + '"').join(',') + ')' + cidQ + '&select=id');
                                               const ids = (ativsR.body || []).map(a => a.id);
                                               if (ids.length) await sbFetch('historico?empresa_id=eq.' + empId + '&periodo=eq.' + encodeURIComponent(per) + '&atividade_id=in.(' + ids.join(',') + ')', { method: 'DELETE' });
                                         } else {
                                               await sbFetch('historico?empresa_id=eq.' + empId + '&periodo=eq.' + encodeURIComponent(per), { method: 'DELETE' });
                                         }
                                         return sendJson(res, 200, { ok: true });
                                   }

                                   const histDelM = pathname.match(/^\/api\/historico\/(\d+)$/);
    if (histDelM && method === 'DELETE') {
          await sbFetch('historico?id=eq.' + histDelM[1], { method: 'DELETE' });
          return sendJson(res, 200, { ok: true });
    }

                                   // ================================================================
                                   // STATUS ANUAL
                                   // ================================================================
                                   if (pathname === '/api/status/anual' && method === 'GET') {
                                         const ano = parseInt(parsed.query.ano) || new Date().getFullYear();
                                         const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                         const [empR, ativsR, easR, histR, grupos] = await Promise.all([
                                               sbFetch('empresas?ativo=eq.1' + cidQ + '&select=id,nome,codigo_interno,setores&order=nome.asc'),
                                               sbFetch('atividades?ativo=eq.1' + cidQ + '&select=id,nome,grupo'),
                                               sbFetch('empresa_atividades?select=*'),
                                               sbFetchTodos('historico?periodo=like.*%2F' + ano + (contaId ? '&conta_id=eq.' + contaId : '') + '&select=empresa_id,periodo,atividade_id,status'),
                                               setoresConta.gruposDaConta(contaId)
                                         ]);
                                         const emps = empR.body || [], ativs = ativsR.body || [], hist = histR.body || [];
                                         const eaPorEmp = agruparHabilitacoes(easR.body || []);
                                         const visao = visaoDe(sessao);
                                         const meses = [];
                                         for (let m = 1; m <= 12; m++) meses.push(String(m).padStart(2, '0') + '/' + ano);
                                         const resultado = emps.map(emp => {
                                               const porMes = {};
                                               for (const per of meses) {
                                                     const eHist = hist.filter(h => h.empresa_id === emp.id && h.periodo === per);
                                                     const { total, concluidas, pct, pendentes, pendentes_lista, por_setor } = calcularEmpresa(emp, ativs, eaPorEmp[emp.id], eHist, grupos, visao);
                                                     porMes[per] = { total, concluidas, pct, pendentes, pendentes_lista, por_setor };
                                               }
                                               return { empresa: { id: emp.id, nome: emp.nome, codigo_interno: emp.codigo_interno || '' }, meses: porMes };
                                         });
                                         return sendJson(res, 200, { meses, empresas: resultado });
                                   }

                                   // ================================================================
                                   // RELATÓRIO DE HISTÓRICO
                                   // ================================================================
                                   if (pathname === '/api/relatorio/historico' && method === 'GET') {
                                         const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                         let q = 'historico?select=*,empresas(nome,codigo_interno,matriz_id),atividades(nome,grupo)' + cidQ + '&order=data.desc&limit=1000';
                                         if (parsed.query.periodo) q += '&periodo=eq.' + encodeURIComponent(parsed.query.periodo);
                                         if (parsed.query.usuario) q += '&usuario=eq.' + encodeURIComponent(parsed.query.usuario);
                                         const r = await sbFetch(q);
                                         const items = (r.body || []).map(h => {
                                               const { empresas, atividades, ...rest } = h;
                                               return { ...rest, empresa_nome: empresas?.nome || null, empresa_codigo: empresas?.codigo_interno || null, empresa_matriz_id: empresas?.matriz_id || null, atividade_nome: atividades?.nome || null, atividade_grupo: atividades?.grupo || null };
                                         });
                                         return sendJson(res, 200, items);
                                   }

                                   // ================================================================
                                   // PERÍODOS
                                   // ================================================================
                                   if (pathname === '/api/periodos' && method === 'GET') {
                                         const ano = new Date().getFullYear();
                                         const ps = [];
                                         for (let m = 12; m >= 1; m--) ps.push(String(m).padStart(2, '0') + '/' + ano);
                                         return sendJson(res, 200, ps);
                                   }

                                   // ================================================================
                                   // NOTAS
                                   // ================================================================
                                   if (pathname === '/api/notas') {
                                         const agora = () => { const d = new Date(); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
                                         if (method === 'GET') {
                                               if (parsed.query.empresa_id) {
                                                     const r = await sbFetch('notas?empresa_id=eq.' + parsed.query.empresa_id + '&periodo=eq.' + encodeURIComponent(parsed.query.periodo || ''));
                                                     return sendJson(res, 200, r.body || []);
                                               }
                                               const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                               const r = await sbFetch('notas?select=*,empresas(nome,codigo_interno)&or=(texto.neq.,anexos.neq.%5B%5D)' + cidQ + '&order=atualizado_em.desc');
                                               const notas = (r.body || []).map(n => { const { empresas, ...rest } = n; return { ...rest, empresa_nome: empresas?.nome || null, empresa_codigo: empresas?.codigo_interno || null }; });
                                               return sendJson(res, 200, notas);
                                         }
                                         if (method === 'POST') {
                                               const body = await readBody(req);
                                               const eId = parseInt(body.empresa_id), per = body.periodo || '';
                                               const nb = { empresa_id: eId, periodo: per, texto: body.texto || '', usuario: body.usuario || '', anexos: body.anexos || [], criado_em: agora() };
                                               if (body.assunto !== undefined) nb.assunto = body.assunto;
                                               if (contaId) nb.conta_id = contaId;
                                               await sbFetch('notas', { method: 'POST', body: nb, prefer: 'return=minimal' });
                                               return sendJson(res, 200, { ok: true });
                                         }
                                         if (method === 'PUT') {
                                               const body = await readBody(req);
                                               const patch = { texto: body.texto, usuario: body.usuario, atualizado_em: agora() };
                                               if (body.assunto !== undefined) patch.assunto = body.assunto;
                                               if (body.anexos !== undefined) patch.anexos = body.anexos;
                                               await sbFetch('notas?id=eq.' + parseInt(body.id), { method: 'PATCH', body: patch });
                                               return sendJson(res, 200, { ok: true });
                                         }
                                         if (method === 'DELETE') {
                                               await sbFetch('notas?id=eq.' + parseInt(parsed.query.id), { method: 'DELETE' });
                                               return sendJson(res, 200, { ok: true });
                                         }
                                   }

                                   // ================================================================
                                   // CONTROLE ADM — exclusivo do dono
                                   // ================================================================
                                   const ADMIN_EMAIL = 'luizfelipedemc@gmail.com';
                                   const ADMIN_SENHA = process.env.ADMIN_SENHA || '';

                                   if (pathname === '/api/admin/auto-token' && method === 'POST') {
                                         try {
                                               const body = await readBody(req);
                                               if (!ADMIN_SENHA || sessao.email !== ADMIN_EMAIL)
                                                     return sendJson(res, 403, { erro: 'Acesso negado' });
                                               return sendJson(res, 200, { token: criarPasse({ tipo: 'adm' }, SESSAO_ADM_DURACAO) });
                                         } catch (e) { return sendJson(res, 500, { erro: e.message }); }
                                   }

                                   if (pathname === '/api/admin/login' && method === 'POST') {
                                         try {
                                               const body = await readBody(req);
                                               if (!ADMIN_SENHA) return sendJson(res, 503, { erro: 'Senha admin não configurada no servidor.' });
                                               if (body.email !== ADMIN_EMAIL || !iguaisSeguro(body.senha, ADMIN_SENHA))
                                                     return sendJson(res, 401, { erro: 'E-mail ou senha incorretos.' });
                                               return sendJson(res, 200, { ok: true, token: criarPasse({ tipo: 'adm' }, SESSAO_ADM_DURACAO) });
                                         } catch (e) { return sendJson(res, 500, { erro: e.message }); }
                                   }

                                   if (pathname === '/api/admin/dados') {
                                         const token = req.headers['x-admin-key'];
                                         if (!ADMIN_SENHA || !lerPasse(token, 'adm'))
                                               return sendJson(res, 401, { erro: 'Não autorizado.' });
                                         try {
                                               const [rContas, rColabs, rEmpresas, rNotas] = await Promise.all([
                                                     sbFetch('contas?select=id,nome_empresa,tipo,plano,dominio,email_dono,criado_em&order=id.desc'),
                                                     sbFetch('colaboradores?select=id,conta_id,nome,email,admin_conta&ativo=eq.1'),
                                                     sbFetch('empresas?select=id,conta_id,razao_social&ativo=eq.1'),
                                                     sbFetch('notas?select=id,conta_id'),
                                               ]);
                                               const contas  = Array.isArray(rContas.body)  ? rContas.body  : [];
                                               const colabs  = Array.isArray(rColabs.body)  ? rColabs.body  : [];
                                               const emprs   = Array.isArray(rEmpresas.body) ? rEmpresas.body : [];
                                               const notas   = Array.isArray(rNotas.body)   ? rNotas.body   : [];
                                               return sendJson(res, 200, {
                                                     totais: {
                                                           contas:        contas.length,
                                                           colaboradores: colabs.length,
                                                           empresas:      emprs.length,
                                                           anotacoes:     notas.length,
                                                     },
                                                     contas: contas.map(c => ({
                                                           ...c,
                                                           colaboradores: colabs.filter(x => x.conta_id === c.id).length,
                                                           empresas:      emprs.filter(x  => x.conta_id === c.id).length,
                                                           anotacoes:     notas.filter(x  => x.conta_id === c.id).length,
                                                           admins:        colabs.filter(x => x.conta_id === c.id && x.admin_conta).length,
                                                     })),
                                               });
                                         } catch (e) { return sendJson(res, 500, { erro: e.message }); }
                                   }

                                   // ================================================================
                                   // STATUS GERAL
                                   // ================================================================
                                   if (pathname === '/api/status/geral' && method === 'GET') {
                                         const periodo = parsed.query.periodo || '';
                                         const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                         const ano = (periodo.split('/')[1] || String(new Date().getFullYear())).replace(/\D/g, '');
                                         const [colsR, empR, ativsR, easR, histR, cesR, grupos, histAnoR, fixR] = await Promise.all([
                                               sbFetch('colaboradores?ativo=eq.1' + cidQ + '&select=id,nome,funcao,foto,admin_conta,setor,setores,encarregado'),
                                               sbFetch('empresas?ativo=eq.1' + cidQ + '&select=*'),
                                               sbFetch('atividades?ativo=eq.1' + cidQ + '&select=*'),
                                               sbFetch('empresa_atividades?select=*'),
                                               sbFetchTodos('historico?periodo=eq.' + encodeURIComponent(periodo) + (contaId ? '&conta_id=eq.' + contaId : '') + '&select=*'),
                                               sbFetch('colaborador_empresas?select=*'),
                                               setoresConta.gruposDaConta(contaId),
                                               // Quem marcou o quê no ano e a lista "Empresas Buscadas" de cada um
                                               sbFetchTodos('historico?periodo=like.*%2F' + ano + (contaId ? '&conta_id=eq.' + contaId : '') + '&select=empresa_id,usuario'),
                                               sbFetch('conta_config?conta_id=eq.' + (contaId || 0) + '&chave=like.fixadas_*&select=chave,valor')
                                         ]);
                                         const cols = colsR.body || [], emps = empR.body || [], ativs = ativsR.body || [];
                                         const hist = histR.body || [], ces = cesR.body || [];
                                         const histAno = Array.isArray(histAnoR.body) ? histAnoR.body : [];
                                         const fixadasDe = {};
                                         (Array.isArray(fixR.body) ? fixR.body : []).forEach(r => { fixadasDe[r.chave.slice(8)] = Array.isArray(r.valor) ? r.valor : []; });
                                         // Carteira (rotina) = empresas vinculadas à pessoa; só elas contam no % dela.
                                         // Eventuais = as da lista "Empresas Buscadas" e as que ela marcou no ano sem serem da carteira.
                                         const carteiraDe = col => new Set(ces.filter(ce => ce.colaborador_id === col.id).map(ce => ce.empresa_id));
                                         const eventuaisDe = (col, carteira) => {
                                               const nome = String(col.nome || '').trim().toLowerCase();
                                               return new Set([
                                                     ...(fixadasDe[String(col.id)] || []),
                                                     ...histAno.filter(h => String(h.usuario || '').trim().toLowerCase() === nome).map(h => h.empresa_id)
                                               ].filter(id => !carteira.has(id)));
                                         };
                                         const eaPorEmp = agruparHabilitacoes(easR.body || []);
                                         const visao = visaoDe(sessao);
                                         const calcEmpresas = (empresas, v) => empresas.map(emp =>
                                               calcularEmpresa(emp, ativs, eaPorEmp[emp.id], hist.filter(h => h.empresa_id === emp.id), grupos, v));
                                         // Administrador vê a equipe toda; encarregado, quem trabalha nos setores que ele vê; os demais, só a si
                                         const visiveis = cols.filter(col => {
                                               if (sessao.admin_conta || col.id === sessao.id) return true;
                                               if (!sessao.encarregado) return false;
                                               const t = trabalhoDe(col);
                                               return !visao || !t || [...t].some(st => visao.has(st));
                                         });
                                         const porColaborador = visiveis.map(col => {
                                               const empIds = carteiraDe(col), evIds = eventuaisDe(col, empIds);
                                               const colEmps = emps.filter(e => empIds.has(e.id));
                                               // O % de cada pessoa conta só os setores dela (e, para o encarregado, só os que ele vê)
                                               const empDetalhe = calcEmpresas(colEmps, intersecao(visao, trabalhoDe(col))).sort((a, b) => a.empresa.nome.localeCompare(b.empresa.nome));
                                               const totalAtv = empDetalhe.reduce((s, e) => s + e.total, 0);
                                               const concluidasT = empDetalhe.reduce((s, e) => s + e.concluidas, 0);
                                               const pct = totalAtv > 0 ? Math.round((concluidasT / totalAtv) * 100) : 0;
                                               const eventuais = calcEmpresas(emps.filter(e => evIds.has(e.id)), intersecao(visao, trabalhoDe(col))).sort((a, b) => a.empresa.nome.localeCompare(b.empresa.nome));
                                               return { colaborador: { id: col.id, nome: col.nome, funcao: col.funcao || '', admin: !!col.admin_conta, encarregado: !!col.encarregado, setores: setoresDe(col), foto: col.foto || null }, empresas: empDetalhe, eventuais, total_empresas: colEmps.length, total_atividades: totalAtv, concluidas: concluidasT, pct };
                                         }).filter(r => r.total_empresas > 0 || r.eventuais.length > 0).sort((a, b) => (b.total_empresas > 0) - (a.total_empresas > 0) || b.pct - a.pct);
                                         const geralEmpresas = calcEmpresas(emps, visao).sort((a, b) => a.empresa.nome.localeCompare(b.empresa.nome));
                                         return sendJson(res, 200, { colaboradores: porColaborador, geral: geralEmpresas });
                                   }

                                   if (pathname === '/api/status' && method === 'GET') {
                                         const nomeCol = parsed.query.colaborador, periodo = parsed.query.periodo || '';
                                         if (!nomeCol) return sendJson(res, 200, []);
                                         const cidQ = contaId ? '&conta_id=eq.' + contaId : '';
                                         const colR = await sbFetch('colaboradores?nome=ilike.' + encodeURIComponent(nomeCol.trim()) + cidQ + '&ativo=eq.1&select=id,nome,setor,setores&limit=1');
                                         if (!colR.body || !colR.body[0]) return sendJson(res, 200, []);
                                         const col = colR.body[0];
                                         if (!sessao.admin_conta && !sessao.encarregado && col.id !== sessao.id) return sendJson(res, 200, []);
                                         const cesR = await sbFetch('colaborador_empresas?colaborador_id=eq.' + col.id + '&select=empresa_id');
                                         const empIds = (cesR.body || []).map(ce => ce.empresa_id);
                                         if (!empIds.length) return sendJson(res, 200, []);
                                         const empQ = 'empresas?id=in.(' + empIds.join(',') + ')&ativo=eq.1&order=nome.asc';
                                         const [empR, ativsR, easR, histR, grupos] = await Promise.all([
                                               sbFetch(empQ),
                                               sbFetch('atividades?ativo=eq.1' + cidQ + '&select=*'),
                                               sbFetch('empresa_atividades?select=*'),
                                               sbFetchTodos('historico?periodo=eq.' + encodeURIComponent(periodo) + (contaId ? '&conta_id=eq.' + contaId : '') + '&select=*'),
                                               setoresConta.gruposDaConta(contaId)
                                         ]);
                                         const emps = empR.body || [], ativs = ativsR.body || [], hist = histR.body || [];
                                         const eaPorEmp = agruparHabilitacoes(easR.body || []);
                                         const v = intersecao(visaoDe(sessao), trabalhoDe(col));
                                         const resultado = emps.map(emp => {
                                               const { por_setor, ...r } = calcularEmpresa(emp, ativs, eaPorEmp[emp.id], hist.filter(h => h.empresa_id === emp.id), grupos, v);
                                               return { ...r, empresa: { id: emp.id, nome: emp.nome, codigo_interno: emp.codigo_interno || '' } };
                                         });
                                         return sendJson(res, 200, resultado.sort((a, b) => a.empresa.nome.localeCompare(b.empresa.nome)));
                                   }

                                   // ================================================================
                                   // EMAILS: Templates
                                   // ================================================================
                                   if (pathname === '/api/templates-email' && method === 'GET') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const r = await sbFetch(`templates_email?conta_id=eq.${contaId}&order=nome_template.asc`);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname === '/api/templates-email' && method === 'POST') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const body = await readBody(req);
                                         const { nome_template, assunto, corpo_html, variaveis_disponiveis } = body;
                                         if (!nome_template || !assunto || !corpo_html)
                                               return sendJson(res, 400, { erro: 'Campos obrigatórios: nome_template, assunto, corpo_html' });
                                         const r = await sbFetch('templates_email', {
                                               method: 'POST',
                                               body: { conta_id: contaId, nome_template, assunto, corpo_html, variaveis_disponiveis: variaveis_disponiveis || [] }
                                         });
                                         return sendJson(res, 201, r.body?.[0] || {});
                                   }

                                   if (pathname.startsWith('/api/templates-email/') && method === 'PATCH') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const tid = pathname.split('/').pop();
                                         const body = await readBody(req);
                                         const r = await sbFetch(`templates_email?id=eq.${tid}&conta_id=eq.${contaId}`, {
                                               method: 'PATCH',
                                               body: { ...body, atualizado_em: new Date().toISOString() }
                                         });
                                         return sendJson(res, 200, { ok: true });
                                   }

                                   if (pathname.startsWith('/api/templates-email/') && method === 'DELETE') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const tid = pathname.split('/').pop();
                                         await sbFetch(`templates_email?id=eq.${tid}&conta_id=eq.${contaId}`, { method: 'DELETE' });
                                         return sendJson(res, 200, { ok: true });
                                   }

                                   // ================================================================
                                   // EMAILS: Agendar e Histórico
                                   // ================================================================
                                   if (pathname === '/api/agendar-email' && method === 'POST') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const body = await readBody(req);
                                         const { empresa_id, template_id, email_destino, variaveis, data_agendada, anexos, enviar_agora, assunto, corpo_html } = body;
                                         if (!email_destino || !data_agendada || !assunto || !corpo_html)
                                               return sendJson(res, 400, { erro: 'Campos obrigatórios: email_destino, data_agendada, assunto, corpo_html' });
                                         const assuntoProcessado = processarTemplate(assunto, variaveis || {});
                                         const corpoProcessado = processarTemplate(corpo_html, variaveis || {});
                                         const r = await sbFetch('emails_agendados', {
                                               method: 'POST',
                                               body: { conta_id: contaId, empresa_id: empresa_id || null, template_id: template_id || null, email_destino, assunto: assuntoProcessado, corpo_processado: corpoProcessado, variaveis_utilizadas: variaveis || {}, data_agendada, anexos: anexos || [], status: 'pendente' }
                                         });
                                         if (r.status >= 400) {
                                               console.error('[Agendar Email] Falha ao inserir em emails_agendados:', JSON.stringify(r.body));
                                               return sendJson(res, 400, { erro: (r.body && (r.body.message || r.body.details)) || 'Erro ao agendar email' });
                                         }
                                         const registro = r.body?.[0] || {};

                                         if (enviar_agora && registro.id) {
                                               const resultado = await enviarEmailSmtp({ email_destino, assunto: assuntoProcessado, corpo_processado: corpoProcessado, anexos: anexos || [] });
                                               const patch = resultado.ok
                                                     ? { status: 'enviado', data_envio_real: new Date().toISOString(), tentativas: 1 }
                                                     : { tentativas: 1, mensagem_erro: resultado.erro };
                                               await sbFetch(`emails_agendados?id=eq.${registro.id}`, { method: 'PATCH', body: { ...patch, atualizado_em: new Date().toISOString() } });
                                               return sendJson(res, 201, { ...registro, ...patch, enviado_agora: true, sucesso: resultado.ok, erro_envio: resultado.ok ? null : resultado.erro });
                                         }

                                         return sendJson(res, 201, registro);
                                   }

                                   if (pathname === '/api/historico-emails' && method === 'GET') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const r = await sbFetch(`emails_agendados?conta_id=eq.${contaId}&order=criado_em.desc&limit=50&select=*,empresas(nome),templates_email(nome_template)`);
                                         return sendJson(res, 200, r.body || []);
                                   }

                                   if (pathname.startsWith('/api/emails-agendados/') && method === 'DELETE') {
                                         if (!contaId) return sendJson(res, 401, { erro: 'Não autenticado' });
                                         const eid = pathname.split('/').pop();
                                         await sbFetch(`emails_agendados?id=eq.${eid}&conta_id=eq.${contaId}`, { method: 'DELETE' });
                                         return sendJson(res, 200, { ok: true });
                                   }

                                   // ================================================================
                                   // CLARA IA
                                   // ================================================================
                                   if (pathname === '/api/clara' && method === 'POST') {
                                         if (!GEMINI_KEY) return sendJson(res, 503, { resposta: 'A chave da API Gemini não está configurada. Peça ao administrador para adicionar GEMINI_API_KEY nas variáveis de ambiente do Render.' });
                                         const body = await readBody(req);
                                         const messages = (body.messages || []).slice(-20).map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
                                         if (!messages.length) return sendJson(res, 400, { resposta: 'Nenhuma mensagem enviada.' });
                                         try {
                                               const r = await geminiFetch(messages);
                                               const text = r?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                                               let parsed;
                                               try {
                                                     const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
                                                     parsed = JSON.parse(cleaned);
                                               } catch { parsed = { resposta: text || 'Não consegui processar sua mensagem. Tente novamente.' }; }
                                               return sendJson(res, 200, parsed);
                                         } catch (e) { return sendJson(res, 500, { resposta: 'Erro ao contatar a IA. Tente novamente.' }); }
                                   }

                                   // ================================================================
                                   // Arquivo estático / 404
                                   // ================================================================
                                   // URLs limpas
                                   const urlMap = { '/login': 'login.html', '/logado': 'index.html', '/controle.adm': 'controle-adm/index.html', '/redefinir-senha': 'redefinir-senha.html' };
                                   if (urlMap[pathname]) return serveFile(res, path.join(PUBLIC, urlMap[pathname]));
                                   // Redireciona URLs antigas para limpas
                                   if (pathname === '/login.html') { res.writeHead(301, { Location: '/login' }); res.end(); return; }
                                   if (pathname === '/index.html') { res.writeHead(301, { Location: '/logado' }); res.end(); return; }

                                   let arquivo = path.join(PUBLIC, pathname === '/' ? 'login.html' : pathname);
    if (!arquivo.startsWith(PUBLIC + path.sep)) return sendJson(res, 404, { erro: 'Endpoint não encontrado' });
    if (fs.existsSync(arquivo) && fs.statSync(arquivo).isDirectory()) arquivo = path.join(arquivo, 'index.html');
    if (fs.existsSync(arquivo)) return serveFile(res, arquivo);
    return sendJson(res, 404, { erro: 'Endpoint não encontrado' });
});

const PORT_FINAL = process.env.PORT || PORT;
server.listen(PORT_FINAL, () => {
    console.log(`✅ Servidor GridFlow rodando em porta ${PORT_FINAL}`);
});
