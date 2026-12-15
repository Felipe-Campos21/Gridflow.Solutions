-- As tabelas de email tinham política liberando tudo para a chave pública (anon),
-- que fica visível em public/js/config.js. Só o servidor (service_role) precisa delas.
DROP POLICY IF EXISTS acesso_total_templates ON public.templates_email;
DROP POLICY IF EXISTS acesso_total_emails ON public.emails_agendados;
