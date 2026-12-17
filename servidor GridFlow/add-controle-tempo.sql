-- Controle de tempo por empresa (Iniciar / Pausar / Finalizar).
-- Rodar uma vez no SQL Editor do Supabase, ANTES de publicar o código novo.
CREATE TABLE IF NOT EXISTS tempo_sessoes (
  id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conta_id       BIGINT      NOT NULL,
  colaborador_id BIGINT      NOT NULL REFERENCES colaboradores(id),
  empresa_id     BIGINT      NOT NULL REFERENCES empresas(id),
  periodo        TEXT        NOT NULL,                -- 'MM/AAAA'
  segundos       INTEGER     NOT NULL DEFAULT 0 CHECK (segundos >= 0), -- tempo já acumulado
  rodando_desde  TIMESTAMPTZ,                         -- preenchido só com o relógio ligado
  iniciado_em    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalizado_em  TIMESTAMPTZ,
  ajustado       BOOLEAN     NOT NULL DEFAULT false,  -- tempo corrigido à mão
  CHECK (rodando_desde IS NULL OR finalizado_em IS NULL)
);

-- Só um relógio ligado por pessoa
CREATE UNIQUE INDEX IF NOT EXISTS tempo_sessoes_um_ligado
  ON tempo_sessoes (colaborador_id) WHERE rodando_desde IS NOT NULL;
-- Só uma sessão aberta por pessoa + empresa + mês
CREATE UNIQUE INDEX IF NOT EXISTS tempo_sessoes_uma_aberta
  ON tempo_sessoes (colaborador_id, empresa_id, periodo) WHERE finalizado_em IS NULL;
CREATE INDEX IF NOT EXISTS tempo_sessoes_conta ON tempo_sessoes (conta_id, periodo);
CREATE INDEX IF NOT EXISTS tempo_sessoes_empresa ON tempo_sessoes (empresa_id);

-- Só o servidor (service_role) acessa; bloqueia a chave pública.
ALTER TABLE tempo_sessoes ENABLE ROW LEVEL SECURITY;

-- Atividades marcadas com o relógio ligado ficam ligadas à sessão
ALTER TABLE historico ADD COLUMN IF NOT EXISTS tempo_sessao_id BIGINT
  REFERENCES tempo_sessoes(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS historico_tempo_sessao
  ON historico (tempo_sessao_id) WHERE tempo_sessao_id IS NOT NULL;

NOTIFY pgrst, 'reload schema';
