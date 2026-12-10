# Organizador de torneios

Site estático (GitHub Pages) com banco no Supabase.

- `supabase.sql`: tabelas e regras de acesso. Rodar uma vez no SQL Editor do Supabase.
- `config.js`: endereço do projeto e chave pública do Supabase.
- `logic.js`: pareamento suíço, desempates e top 8 (política de pareamento e desempate de Flesh and Blood).
- `app.js`: interface.
- `vendor/supabase.js`: supabase-js 2.119.2 (UMD).

A primeira conta criada vira organizador. As demais são jogadores: cada uma recebe um ID de 6 dígitos, pode se inscrever em eventos abertos e só reporta resultados de eventos em que está inscrita.
