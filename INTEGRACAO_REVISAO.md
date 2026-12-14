# Importação unificada de OPs V1.1

## Operação

O PCP confirma o PDF no Kanban. A RPC existente preserva os resultados `criada`, `duplicada` e `erro`. Na mesma transação, os itens efetivamente persistidos e as duplicatas elegíveis formam um manifesto na fila privada. A Revisão pode estar indisponível durante a confirmação. O Kanban responde com o resultado local e o histórico de envio mostra o status em separado.

Uma duplicata só é candidata se a OP ainda estiver aberta, o código tiver 15 dígitos, os campos confirmados coincidirem com o registro canônico e a localização constar de um documento com o mesmo hash. Divergências e OPs encerradas aparecem na consulta de saúde. A carga histórica começa desligada. O PCP consulta a prévia, seleciona até 30 OPs, registra a justificativa, simula e confirma. O servidor compara a seleção aprovada com o estado atual e agrupa por PDF.

## Contrato de transporte V1

`sync-revisao` envia `POST multipart/form-data`, com `manifest` em JSON e `pdf` com os bytes originais. `file.name` é o nome cadastrado e `file.sha256` é o SHA-256 do PDF. O limite de bytes é aplicado sobre o corpo recebido. O Postgres persiste o SHA-256 do manifesto na representação UTF-8 canônica de `jsonb::text`. O worker envia essa representação diretamente para evitar diferenças de ordenação, formatação decimal e espaços introduzidas por outra serialização. Os itens são ordenados por página, região e ID.

Campos do envelope: `schema_version`, `event_id`, `source_project`, `source_import_id`, `source_actor_id`, `source_kind`, `occurred_at`, `file`, `items`. Cada item tem `source_order_id`, `codigo_barras`, `source_page`, `source_region`, `confirmed_fields` e `corrections`. Os dois parsers usam páginas e regiões a partir de 1. O receptor calcula os campos derivados com o parser da Revisão. Os prazos e estados operacionais do Kanban ficam no banco de origem.

Exemplo sintético do escopo de uma ficha:

```json
{
  "source_order_id": "00000000-0000-4000-8000-000000000001",
  "source_page": 1,
  "source_region": 1,
  "codigo_barras": "700000000000001",
  "confirmed_fields": {
    "tear": "E00001", "artigo": "00001-1", "situacao_microdata": "002", "cor": "00001",
    "batidas": "8,5", "descricao_artigo": "Amostra sintética", "descricao_cor": "00001",
    "metragem_prevista": 10.5, "rolo_urdume": null, "item": "1", "numero_peca": "1",
    "ligamento_tear": "TELA", "pedido": "00000000", "cliente": "Teste", "data_impressao": null
  },
  "corrections": {}
}
```

A assinatura HMAC-SHA256 é o hexadecimal em minúsculas do array JSON UTF-8 `[1, sourceProject, targetProject, keyId, eventId, timestamp, nonce, manifestHash, pdfHash]`. O envio usa os cabeçalhos `x-review-key`, `x-review-event`, `x-review-time`, `x-review-nonce`, `x-review-manifest`, `x-review-pdf` e `x-review-signature`. Cada envio gera nonce novo. O relógio deve ficar dentro da janela de cinco minutos. O destino devolve `event_id`, `manifest_hash`, `pdf_hash`, `target_batch_id`, `state`, `counts` e `items`. O Kanban confirma apenas com esses identificadores compatíveis e um resultado por item.

## Segurança e recuperação

Cada projeto usa as próprias credenciais server-side. O HMAC tem segredo dedicado de 32 bytes. O scheduler usa outro segredo de 32 bytes. O receptor autentica antes de ler o corpo e utiliza a verificação HMAC do Web Crypto. Nonces têm unicidade persistente. Não há URLs declaradas pelo manifesto nem redirecionamentos no transporte. O hash, a assinatura PDF, os limites e o parser são verificados antes do commit. As tabelas da fila e dos recibos têm RLS e as RPCs técnicas são restritas a `service_role`. O PCP pode consultar a fila. Somente administrador altera flags e reprocessa falhas terminais.

Um lease de três minutos limita a concorrência. O token de lease impede confirmações atrasadas. Falhas temporárias usam retentativas com atraso crescente, jitter e `Retry-After`. Após dez tentativas, o evento fica disponível para reprocessamento auditado. Conflito cadastral não sofre retry infinito. Um recibo durável permite retomar após perda da resposta. PDFs referenciados pelo recebimento ficam fora da limpeza comum, mesmo com revisão de campo pendente.

## Homologação, ativação e rollback

1. Validar dois projetos isolados ou duas pilhas Supabase locais independentes. Confirmar Auth, Storage, Realtime, Edge, pg_cron, pg_net e Vault. Conferir custos, capacidade, Advisors e limites reais de CPU, memória, duração e transferência. No Kanban oficial, conferir DDL com as migrations antes de preparar a aplicação incremental. Na Revisão, as migrations V1 foram aplicadas com versões remotas diferentes de várias versões locais. Não usar `db push` às cegas.
2. Fazer backup dos dois bancos e dos buckets privados. Restaurar em isolamento e conferir contagens e amostras de recibos e vínculos. Aplicar as migrations de homologação na Revisão antes do Kanban, depois publicar `receive-kanban-import` e `sync-revisao` exclusivamente nas pilhas de homologação.
3. Configurar `KANBAN_HMAC_KEYS` na Revisão como objeto JSON por `key_id`. Configurar no Kanban `REVIEW_HMAC_KEY_ID`, `REVIEW_HMAC_SECRET`, `REVIEW_CRON_TOKEN` e `REVIEW_RECEIVER_URL`. Para isolamento, definir `REVIEW_HOMOLOGATION_RECEIVER_URL` com a mesma URL de destino isolado. Na rotação, adicionar a nova chave no receptor, trocar `key_id` e segredo no worker e remover a anterior depois do intervalo de trânsito validado. Nenhum segredo é variável Vite.
4. Criar no Vault do Kanban os valores `review_worker_url` e `review_cron_token`. Agendar a cada minuto pelo Supabase Cron, usando o SQL abaixo no ambiente autorizado. Conferir respostas de `pg_net` e a idade da fila. Configurar alertas operacionais independentes do navegador para atraso superior a cinco minutos, falhas terminais, erros de credencial e Cron sem execução antes da ativação oficial.

```sql
select cron.schedule('ecosimple-review-sync', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'review_worker_url'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'review_cron_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 110000
  );
$job$);
select cron.schedule('ecosimple-review-health', '* * * * *', 'select public.eco_review_monitor()');
```

5. Com as flags desligadas, verificar o login, a importação manual da Revisão e o Kanban normal. Em homologação, ativar `enqueue` e `dispatch`, desligar a simulação, enviar os quatro PDFs e reconciliar por `event_id`, hashes, recibos e peças. Testar parada e retomada do Cron, conflito em peça existente e resposta perdida. Homologar com PCP antes de solicitar autorização e janela de implantação oficial. Liberar carga histórica em fase posterior.
6. Para rollback, desligar `dispatch` e suspender o Cron se necessário. A fila permanece persistente. Se desligar `enqueue`, registrar o intervalo para prévia e carga seletiva posterior. Restaurar o frontend anterior, mantendo as migrations compatíveis. Preservar PDFs, apontamentos, fila e recibos. Tratar correções de dados por evento e com auditoria.

## Compatibilidade e verificação local

O Kanban V1 continua chamando `eco_confirm_import` com a assinatura original. A UI V1.1 deve ser publicada após as migrations. A Revisão V1 continua usando `stage_import` e `commit_import` com autenticação humana. A integração não depende da publicação simultânea das UIs. Receptor e worker aceitam apenas a versão 1.

Executar `pnpm test` e `pnpm build` em ambos. No Kanban, `node tests/benchmark-integration.mjs` mede a confirmação SQL em duas bases PGlite com 100 mil OPs sintéticas. Na Revisão, definir `TEST_KANBAN_REPO` e `TEST_INTEGRATION_PDFS` para os caminhos privados e executar `node --experimental-strip-types --test tests/kanban-integration.test.mjs`. Esse teste usa dois bancos SQL separados, os parsers reais, HMAC e quatro PDFs privados, com Storage representado por metadados locais. A validação das pilhas reais deve cobrir o restante da matriz V1.1.

### Medições e evidências locais

O inventário em leitura identificou `main` como branch padrão do Kanban e `codex/revisao-v1` como padrão da Revisão. Os bancos oficiais usam Postgres 17.11 e 17.12, respectivamente, ambos em `us-east-1`, com buckets privados. Os Advisors de produção foram consultados antes da implantação, portanto os resultados descrevem a V1 existente.

| Advisor da V1 | Kanban | Revisão |
| --- | ---: | ---: |
| RPC `SECURITY DEFINER` executável por usuário autenticado | 5 | 31 |
| Proteção de senhas vazadas | 1 | 1 |
| Tabela com RLS habilitada e sem policy | 0 | 7 |
| FK sem índice de cobertura | 15 | 22 |
| Índice sem uso observado | 14 | 13 |
| Avaliação de função auth em policy por linha | 3 | 0 |
| Múltiplas policies permissivas | 0 | 8 |

As RPCs humanas expostas continuam responsáveis pela autorização, e as tabelas técnicas ficam privadas com RLS habilitada e sem policies públicas. Os achados existentes precisam de revisão na homologação e não motivaram alterações no ambiente oficial.

| Confirmação SQL | P50 | P95 | P99 |
| --- | ---: | ---: | ---: |
| V1 sem fila | 9,23 ms | 27,89 ms | 39,66 ms |
| V1.1 com fila | 11,89 ms | 28,02 ms | 46,89 ms |

Cada braço usa 60 medições após 10 aquecimentos, alternando a ordem de execução. Cada importação confirma 13 fichas sintéticas. O P95 aumentou 0,5% nessa execução local. P50 e P99 também aumentaram. O ensaio inclui a transação SQL e exclui rede, upload, Edge e hardware industrial. Ainda faltam a medição com 10 terminais simultâneos, os tempos de busca, gravação, dashboard e sincronização, e o limite de 100 páginas em execução Supabase real.

Os quatro PDFs privados confirmaram 31 peças, 16 páginas, 1.319,50 m, duas peças com metragem zero, 37 registros de urdume e 69 de trama. A reentrega retornou recibo persistido e preservou os ciclos e fios. Testes locais verificaram seleção parcial, falha por ficha, rollback por falha posterior ao enqueue, autorização, lease, fencing, retry, replay, divergência de manifesto e carga histórica idempotente. O teste legado do Kanban que exige cinco PDFs ficou fora da execução. A validação em PGlite usa stubs ao redor das APIs Supabase e não substitui a homologação com duas pilhas reais.

### Pendências da homologação

- Conferir as duas pilhas isoladas, configuração e custos reais, Advisors, limites de Edge e verificação de navegador para o fluxo novo.
- Rodar falhas HTTP reais, Cron interrompido, timeout, queda do worker, lease vencido, concorrência com importação manual e solicitação PCP, restauração de backup e reconciliação com as pilhas reais.
- Homologar o Cron de alertas e definir o encaminhamento dos alertas persistidos para o canal de suporte. O administrador já pode exportar a página filtrada de eventos em CSV. A reconciliação consolidada entre os bancos ainda precisa ser homologada.
- Aprovar com o PCP o tratamento das pendências históricas sem original e a retenção dos manifestos, tentativas e recibos. Autorizar separadamente a implantação em produção e a carga inicial.

### Arquivos do Kanban

- Interface: `src/import.tsx`, `src/main.tsx`, `src/review-integration.tsx`.
- Migrations: `supabase/migrations/20261214000100_review_integration_queue.sql`, `20261214000200_review_integration_operations.sql`, `20261214000300_review_enqueue_on_confirmation.sql`, `20261214000400_review_integration_monitoring.sql`.
- Edge: `supabase/config.toml`, `supabase/functions/sync-revisao/index.ts`, `supabase/functions/_shared/review-wire.ts`.
- Testes: `playwright.config.ts`, `tests/browser/review-integration.spec.ts`, `tests/database.test.ts`, `tests/review-wire.test.ts`, `tests/benchmark-integration.mjs`.
- Operação: `INTEGRACAO_REVISAO.md`.
