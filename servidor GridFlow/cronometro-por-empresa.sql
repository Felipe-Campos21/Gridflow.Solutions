-- Cronômetro por empresa, independente do período.
-- Os meses (competências) de cada sessão passam a vir das atividades marcadas com ela aberta (historico.tempo_sessao_id).
-- Rodar uma vez no SQL Editor do Supabase, ANTES de publicar o código novo.

-- Sessões novas não têm período; as antigas mantêm o que tinham (usado só quando não há atividade ligada).
ALTER TABLE tempo_sessoes ALTER COLUMN periodo DROP NOT NULL;

-- Só uma sessão aberta por pessoa + empresa (antes era por pessoa + empresa + mês)
DROP INDEX IF EXISTS tempo_sessoes_uma_aberta;
CREATE UNIQUE INDEX IF NOT EXISTS tempo_sessoes_uma_aberta
  ON tempo_sessoes (colaborador_id, empresa_id) WHERE finalizado_em IS NULL;

NOTIFY pgrst, 'reload schema';
