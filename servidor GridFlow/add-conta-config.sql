-- Configurações da conta que antes ficavam só no navegador (localStorage):
--   grupos      -> { "<grupo>": { setor, prazo } }
--   atv_regimes -> { "<atividade_id>": [ { regime, prazo } ] }
--   setores     -> [ "<nome do setor>" ]
-- Rodar uma vez no SQL Editor do Supabase.
CREATE TABLE IF NOT EXISTS conta_config (
  conta_id      BIGINT      NOT NULL DEFAULT 0,
  chave         TEXT        NOT NULL,
  valor         JSONB       NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conta_id, chave)
);

-- Só o servidor (service_role) acessa; bloqueia a chave pública.
ALTER TABLE conta_config ENABLE ROW LEVEL SECURITY;
