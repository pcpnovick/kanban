# EcoSimple Kanban

Aplicação React e TypeScript para o fluxo de produção de tecidos. O Supabase armazena OPs, ciclos, movimentos, prazos e PDFs privados. O navegador extrai a camada textual do Microdata e exige conferência do PCP.

## Desenvolvimento

1. Instale Node.js 24 e pnpm 11.25.0.
2. Execute `pnpm install --frozen-lockfile`.
3. Copie `.env.example` para `.env.local` e preencha a chave publicável do projeto.
4. Execute `pnpm dev` e abra `http://localhost:5173/kanban/`.

## Supabase

1. Vincule a CLI ao projeto `dbtoakjitjbddfjyknaj`. Confira o esquema e o histórico de migrações antes de aplicar os arquivos em `supabase/migrations`, em ordem.
2. Configure o endereço do GitHub Pages como Site URL. Cadastre o mesmo endereço e as URLs locais de desenvolvimento como redirecionamentos autorizados. Desabilite o cadastro público.
3. Crie o primeiro usuário administrativo em Authentication e, pelo SQL Editor, associe o UUID real da conta ao perfil inicial.

   ```sql
   insert into public.profiles (id, full_name, role)
   values ('UUID_DO_USUARIO', 'Nome do administrador', 'ADMINISTRADOR');
   ```

4. Publique `ecosimple-admin` conforme `supabase/config.toml`. A função valida o token e consulta o perfil ativo antes de chamar a API administrativa. Configure SMTP e teste convites e redefinições com o destinatário autorizado.

## GitHub Pages

No repositório `pcpnovick/kanban`, configure Pages para usar GitHub Actions. Defina a variável de repositório `VITE_SUPABASE_PUBLISHABLE_KEY` com a chave publicável e envie a branch `main`. O workflow roda checagens e testes antes da publicação.

## Verificações

- `pnpm lint` verifica os tipos.
- `pnpm test` roda testes de domínio e integração SQL com PGlite.
- Defina `ECO_PDF_DIR` com a pasta que contém os cinco PDFs originais para incluir os testes de extração real. Os documentos ficam fora do Git.
- `pnpm exec playwright install chromium` prepara o navegador. `pnpm exec playwright test` verifica a interface em 360 e 1280 px.
- `pnpm build` gera o site estático em `dist`, com o caminho base `/kanban/`.

A extração usa regiões ancoradas ao cabeçalho de cada bloco e lê o número visível sob o código de barras. PDFs protegidos geram erro e blocos ilegíveis exigem digitação e conferência. A revisão de acabamento permite registrar datas e fornecedor opcionais. O período do painel gerencial usa o prazo vigente. Retornos imediatos seguem a permissão de movimentação do setor. Retornos que pulam etapas e reaberturas exigem supervisor ou administrador.
