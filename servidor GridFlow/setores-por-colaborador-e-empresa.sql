-- Setores por colaborador e por empresa (rodar uma vez no SQL Editor do Supabase, ANTES do deploy)
--
-- colaboradores.setores           -> setores em que a pessoa trabalha (vazio = todos)
-- colaboradores.encarregado       -> 1 = acompanha a equipe dos setores dela
-- colaboradores.setores_acompanha -> outros setores que o administrador liberou para o encarregado
-- empresas.setores                -> setores que o escritório atende nesta empresa (vazio = todos)
--
-- Só acrescenta colunas; a coluna antiga "setor" fica como está.

ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS setores           JSONB;
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS encarregado       SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS setores_acompanha JSONB;
ALTER TABLE empresas      ADD COLUMN IF NOT EXISTS setores           JSONB;

-- Quem já tinha um setor passa a tê-lo na lista nova
UPDATE colaboradores
   SET setores = jsonb_build_array(trim(setor))
 WHERE setores IS NULL AND coalesce(trim(setor), '') <> '';
