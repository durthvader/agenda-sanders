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

- Em **Alunos**, cadastre o aluno, os contatos e quem paga. Um contato pode ser vinculado a mais de um aluno. Ao inativar um aluno, você preserva as aulas e cobranças existentes e retira o cadastro das opções de novas aulas.
- Em **Agenda**, escolha um dia ou comece pela ficha do aluno. As faixas de disponibilidade mostram quando você costuma dar aulas. Bloqueios e aulas agendadas impedem gravar horários sobrepostos. Uma série semanal salva todas as ocorrências juntas e permite pular datas. Editar uma aula da série altera só aquela ocorrência.
- Em **Pendências**, confirme a duração real e o valor depois que o horário terminar. Você pode cancelar ou remarcar pela própria agenda antes do horário. Na remarcação sem taxa, a cobrança fica para a nova aula quando ela for confirmada. O histórico preserva o vínculo entre as duas datas.
- Em **Cobranças**, acompanhe o saldo por aluno ou responsável, registre pagamentos até o valor em aberto e revise o PDF antes de compartilhar. A data do recebimento segue o fuso da agenda. Se o celular permitir compartilhar arquivos, use o menu de compartilhamento. Você também pode baixar o PDF.
- Em **Indicadores**, as aulas entram pelo dia agendado e os pagamentos pelo dia do recebimento. O saldo mostra o que está em aberto hoje nas aulas do período. O ticket médio divide o valor cobrado pelas aulas realizadas pelo número dessas aulas. A taxa de cancelamento divide os cancelamentos pelo total de aulas com resultado registrado.

Em **Ajustes**, o fuso começa em `America/Fortaleza`. Ao alterá-lo, os horários locais das aulas agendadas e dos bloqueios permanecem iguais e o sistema recalcula quando eles ocorrem. As aulas com resultado registrado preservam as datas e os horários gravados.

Cadastre as datas dos feriados que você quer usar. Se houver mais de um ajuste de preço aplicável, vale o maior percentual. As faixas de horário usam o início da aula. O valor por hora, o ajuste aplicado e o contato financeiro ficam registrados por aula.

## Testes e manutenção

```powershell
npm test
npm run build
npm run check
npm run test:mobile
```

`npm test` verifica as regras da agenda. `npm run build` prepara os arquivos estáticos. `npm run check` repete essas verificações e compila o Worker sem publicar.

`npm run test:mobile` usa o Chrome instalado, dados fictícios e um banco D1 temporário. Os resultados ficam em `test-results/`. Para usar o Edge, defina `$env:AGENDA_BROWSER_CHANNEL = 'msedge'` no PowerShell antes de rodar o teste.

## Backup e restauração

Em **Ajustes → Exportar dados**, baixe um JSON com os registros. Você pode consultar essa cópia fora da agenda. Para restaurar o banco pelo Wrangler, guarde também uma cópia SQL do D1 em um local protegido. `backups/` fica fora do Git.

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

## Publicar no Cloudflare

1. Entre no Cloudflare pelo Wrangler e confira se a conta tem acesso ao Workers e ao D1.

   ```powershell
   npx wrangler login --scopes account:read user:read pages:write workers:write workers_scripts:write d1:write
   npx wrangler whoami
   npx wrangler d1 list
   ```

2. Na primeira publicação, crie o banco e copie o `database_id` retornado para a entrada `DB` de `wrangler.json`. Para usar um banco existente, confira primeiro o nome, o identificador e a conta.

   ```powershell
   npx wrangler d1 create agenda-sanders --update-config=false
   npm run deploy
   ```

3. Gere uma chave própria para a Mel no ambiente publicado. Guarde a chave original e forneça apenas o hash quando o Wrangler pedir o valor de `AGENDA_KEY_HASH`. Enquanto o Worker estiver sem esse segredo, a API mantém o acesso aos dados fechado. [Segredos do Cloudflare Workers](https://developers.cloudflare.com/workers/configuration/secrets/)

   ```powershell
   node -e "const c=require('node:crypto'); const key=c.randomBytes(32).toString('base64url'); console.log('Chave da Mel: '+key); console.log('Hash para o Wrangler: '+c.createHash('sha256').update(key).digest('hex'));"
   npx wrangler secret put AGENDA_KEY_HASH
   ```

4. Abra o endereço que o Wrangler retornar. Confira se a API recusa pedidos sem sessão e faça um login com a chave da Mel antes de cadastrar dados reais. Nas próximas versões, `npm run deploy` verifica a compilação, aplica as migrações pendentes e publica o Worker.

Um endereço `workers.dev` segue o formato `<worker>.<subdomínio-da-conta>.workers.dev`. Para usar `agenda.sanders.workers.dev`, a conta precisa usar o subdomínio `sanders` e o Worker precisa ter o nome `agenda`. O endereço sugerido respondeu HTTP 404 na verificação inicial. A disponibilidade da combinação depende da conta autenticada. [Endereços `workers.dev`](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

O projeto pode usar o Workers Free dentro das cotas da conta. A Cloudflare informa 100 mil requisições por dia e 10 ms de CPU por requisição no Workers Free. No D1 Free, o limite é de 500 MB por banco, com 5 milhões de linhas lidas e 100 mil gravadas por dia na conta. Confira as cotas da conta antes da primeira publicação. [Limites do Workers](https://developers.cloudflare.com/workers/platform/limits/) · [Limites do D1](https://developers.cloudflare.com/d1/platform/limits/) · [Preços do D1](https://developers.cloudflare.com/d1/platform/pricing/)
