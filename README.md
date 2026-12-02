# Agenda Sanders

Agenda de aulas particulares da Mel Sanders. A interface usa português do Brasil e valores em reais. Mel acessa as aulas, os contatos e as cobranças por uma chave individual. [Repositório privado](https://github.com/durthvader/agenda-sanders)

O navegador carrega a interface em HTML, CSS e JavaScript. Um Cloudflare Worker serve os arquivos, valida o acesso e grava os dados no D1. Essa estrutura reúne o servidor, o banco e a hospedagem em um projeto. O navegador gera o PDF de cobrança com os dados selecionados pela Mel.

## Abrir no computador

Use Node.js 22 ou mais recente e rode os comandos abaixo no PowerShell.

```powershell
Set-Location -LiteralPath 'C:\Users\roger\OneDrive\Meus Projetos\AgendaSanders'
npm ci
node scripts/access-key.mjs
npm run dev
```

Abra [a agenda local](http://127.0.0.1:8787/) e entre com a chave gerada na primeira execução. Guarde a chave em um gerenciador de senhas. O script gera 256 bits aleatórios, mostra a chave uma vez no console e grava o hash no `.dev.vars`. O Git ignora esse arquivo, e o Wrangler mantém os dados locais em `.wrangler/`.

## Uso diário

- Em **Alunos**, cadastre os contatos na ficha de cada aluno, escolha o parentesco e marque um único responsável financeiro. Para irmãos, cadastre o responsável em cada ficha. O app usa o responsável escolhido no PDF das novas aulas. Ao inativar um aluno, você preserva as aulas e cobranças existentes e retira o cadastro das opções de novas aulas.
- Em **Agenda**, toque no nome do mês para escolher mês e ano. Escolha o dia no calendário ou comece pela ficha do aluno. Escolha a matéria ou use **Definir depois** para preencher na confirmação. A duração inicial é de 90 minutos e pode ser ajustada em blocos de 30 minutos. O preço padrão fica na ficha do aluno e pode ser ajustado por aula. As faixas de disponibilidade mostram quando você costuma dar aulas. Bloqueios e aulas agendadas impedem gravar horários sobrepostos. As séries semanais já cadastradas permanecem na agenda; editar uma de suas aulas altera só aquela ocorrência.
- Para criar um horário recorrente, em **Nova aula → Repetição** escolha **Aula fixa por semestre**, revise as datas e confirme. O período pode atravessar anos, até 104 semanas; a escala divide automaticamente as aulas por semestre. A agenda marca o aluno como fixo e mostra o horário em **Agenda → Escala fixa**. Nessa tela, selecione o semestre, consulte os horários e a disponibilidade atual, ou edite e encerre um horário a partir de uma data. Alterações valem somente para o semestre escolhido. Aulas já iniciadas, com resultado, cobrança, pagamento ou alteradas individualmente são preservadas; conflitos impedem a alteração inteira. Os espaços livres da escala são apenas uma referência semanal: confira aulas avulsas, exceções e deslocamentos na agenda.
- Em **Aulas → A confirmar**, registre o resultado, a duração real e o valor depois que o horário terminar. No **Histórico**, busque pelo nome do aluno e use **Editar resultado**. **Desfazer remarcação** restaura o horário original quando ele estiver livre e retira da agenda a substituta que ainda está marcada. Se a aula tiver uma cobrança ou um pagamento, corrija o registro no histórico de **Cobrar** ou **Receber** primeiro.
- Em **Cobrar → A cobrar**, escolha as aulas do aluno, gere o PDF e marque o envio. Em aparelhos compatíveis, **Compartilhar mensagem e PDF** abre o compartilhamento do dispositivo: escolha WhatsApp e o contato e confira o texto e o arquivo antes de enviar. Para abrir diretamente a conversa cadastrada, use **Baixar e abrir WhatsApp** e anexe o PDF baixado. Nenhuma opção marca o envio automaticamente. Se você cadastrar uma chave Pix em **Ajustes**, o PDF inclui o QR Code com o saldo selecionado. Consulte os envios na aba **Histórico**.
- Em **Receber → A receber**, registre o valor e a data quando receber o pagamento de uma cobrança. Um pagamento parcial abate primeiro as aulas mais antigas da seleção. Consulte ou desfaça pagamentos na aba **Histórico**.
- Em **Resumo**, a data da aula define o período do total, dos pagamentos e do saldo. O ticket médio divide o valor cobrado pelas aulas realizadas pelo número dessas aulas. Os percentuais de cancelamento e remarcação usam o total de aulas com resultado registrado.

A agenda usa o horário de Fortaleza (`America/Fortaleza`).

Em **Ajustes**, abra o ano em **Feriados** para consultar ou editar as datas. A seção **Matérias** controla as opções do seletor de aulas. Depois de editar essas listas, clique em **Salvar ajustes**. Em **Colégios**, cadastre e edite os nomes que aparecem na ficha do aluno.

O app calcula o valor proporcional à duração. Uma aula de 90 minutos a R$ 60 por hora custa R$ 90 antes dos ajustes. Os ajustes podem ser percentuais ou acréscimos em reais por hora, inclusive para sábado, domingo, feriados e faixas de horário. Cadastre as datas dos feriados que você quer usar. Se houver mais de um ajuste aplicável, vale aquele que resultar no maior preço por hora; eles não são somados. As faixas de horário usam o início da aula. O preço, o ajuste aplicado e o contato financeiro ficam registrados por aula.

## Testes e manutenção

```powershell
npm test
npm run build
npm run check
npm run test:mobile
```

`npm test` verifica as regras da agenda. `npm run build` prepara os arquivos estáticos. `npm run check` repete essas verificações e compila o Worker sem publicar.

`npm run test:mobile` usa o Chrome instalado, o perfil de iPhone 13 do Playwright, dados fictícios e um banco D1 temporário. Os resultados ficam em `test-results/`. No PowerShell, use `$env:AGENDA_BROWSER_CHANNEL = 'msedge'` para testar com Edge ou `'webkit'` para usar o WebKit do Playwright. Se precisar instalar o WebKit, rode `npx playwright-core install webkit`. Para mudar o perfil, defina `$env:AGENDA_IPHONE_PROFILE = 'iPhone 16'` antes de rodar o teste.

## Backup e restauração

Em **Ajustes → Cópia dos dados**, use **Baixar Excel** para consultar os registros em abas ou **Baixar JSON** para guardar uma cópia completa dos dados da agenda. Para restaurar o banco pelo Wrangler, guarde também uma cópia SQL do D1 em um local protegido. `backups/` fica fora do Git.

```powershell
New-Item -ItemType Directory -Path backups -Force | Out-Null
$arquivo = './backups/agenda-sanders-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.sql'
npx wrangler d1 export DB --remote --output $arquivo
```

Restaure em um banco separado e vazio. O arquivo SQL completo inclui as tabelas e o histórico de migrações, então importe o SQL antes de rodar qualquer migração em um banco novo. [Importação e exportação no D1](https://developers.cloudflare.com/d1/best-practices/import-export-data/)

```powershell
npx wrangler d1 create agenda-sanders-restaurada --update-config=false
npx wrangler d1 execute agenda-sanders-restaurada --remote --file $arquivo
npx wrangler d1 execute agenda-sanders-restaurada --remote --command 'SELECT collection, COUNT(*) AS total FROM agenda_records GROUP BY collection; SELECT revision FROM agenda_metadata; SELECT name FROM d1_migrations;'
```

Compare as contagens e a revisão com a cópia escolhida. Depois de validar a restauração, use o nome e o identificador do banco restaurado na configuração do Worker e publique. Preserve o banco original até confirmar que os dados aparecem corretamente. O Time Travel do D1 restaura o banco no lugar. O histórico disponível é de sete dias no Workers Free e 30 dias no Workers Paid. [Time Travel no D1](https://developers.cloudflare.com/d1/reference/time-travel/)

## Publicação no Cloudflare

O endereço de produção é [agenda.melsanders.workers.dev](https://agenda.melsanders.workers.dev/). A conta gratuita **Agenda Sanders** reúne o Worker `agenda` e o banco `agenda-sanders`. O Cloudflare informou que `sanders` estava indisponível e registrou `melsanders`. [Endereços `workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

Para atualizar a versão existente, autentique o Wrangler na conta do projeto e rode `npm run deploy`. O comando verifica a compilação, aplica as migrações pendentes e publica o Worker. O Cloudflare preserva o segredo `AGENDA_KEY_HASH` em novas publicações. [Segredos do Cloudflare Workers](https://developers.cloudflare.com/workers/configuration/secrets/)

### Chave de produção

O Windows guarda a chave inicial criptografada no perfil local em `%LOCALAPPDATA%\AgendaSanders\chave-mel.dpapi`. Para copiá-la no mesmo perfil, rode no PowerShell e cole no campo **Chave de acesso** da agenda.

```powershell
$arquivo = Join-Path $env:LOCALAPPDATA 'AgendaSanders\chave-mel.dpapi'
$chave = Get-Content -LiteralPath $arquivo | ConvertTo-SecureString
[Net.NetworkCredential]::new('', $chave).Password | Set-Clipboard
```

Para trocar a chave, gere outro valor aleatório de 32 bytes, guarde-o em um gerenciador de senhas e envie o hash SHA-256 para `npx wrangler secret put AGENDA_KEY_HASH`. A troca encerra as sessões abertas.

### Publicar em outra conta

Use o `account_id` da nova conta em `wrangler.json`. Crie um banco D1, copie o `database_id` para a entrada `DB` e aplique as migrações com `npx wrangler d1 migrations apply DB --remote`. Registre o subdomínio da conta, configure a chave de produção e publique. Para incluir o segredo na primeira publicação, use `wrangler deploy --secrets-file` com um arquivo temporário fora do repositório contendo apenas o hash. [Criar uma conta gratuita adicional](https://developers.cloudflare.com/fundamentals/account/create-account/) · [Enviar segredos junto com o código](https://developers.cloudflare.com/workers/configuration/secrets/#upload-secrets-alongside-code)

O Workers Free inclui 100 mil requisições por dia e 10 ms de CPU por requisição. No D1 Free, o limite é de 500 MB por banco, com 5 milhões de linhas lidas e 100 mil gravadas por dia na conta. [Limites do Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Limites do D1](https://developers.cloudflare.com/d1/platform/limits/) · [Preços do D1](https://developers.cloudflare.com/d1/platform/pricing/)
