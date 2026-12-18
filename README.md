# Domo · Garden Prestige — Casa E (Valongo)

Dashboard 3D local para a moradia T3XL (Casa E, condomínio Garden Prestige), pensado para um
**tablet de parede de 11"** (Samsung Galaxy Tab A11+, 1280×800 @1.5) servido por um **Raspberry Pi**.
Sem dependências externas em runtime: three.js r172 e a fonte Outfit estão em `public/vendor/`.

## Executar

```bash
node server.js          # Node >= 18, sem npm install
# tablet:   http://<IP-do-Pi>:3000/
# operador: http://<IP-do-Pi>:3000/operador
# admin:    http://<IP-do-Pi>:3000/admin
```

Com `.env` na raiz (ver `.env.example`), o servidor lê-o ao arrancar: `HA_URL`, `HA_TOKEN`, `ADMIN_PIN`.

A mesma página serve duas versões:

- **`/` (tablet de parede):** controlo rápido. Acesso rápido (porta, portão, carro, água quente),
  dispositivos do piso, clima e cenas; a energia aparece só como resumo de leitura no topo.
- **`/operador` (PC):** energia, animais e definições (os planeados estão no `/admin`).
- **`/admin` (PC, sem 3D):** painel de controlo da casa: visão geral, todos os dispositivos (controlo,
  planeado, acesso rápido), **ligação ao Home Assistant** (ligar entidades a dispositivos do 3D ou
  importar entidades novas), SmartThings, energia (medições reais; `?sim=1` simula), animais, definições e registo.

As definições do tablet mudam-se no operador e chegam ao tablet pelo SSE. No tablet não há botão:
abrem com um toque longo de 2 s no relógio.

## Instalar no servidor de casa (Docker)

O **Home Assistant é o cérebro**: cada aparelho entra pela integração própria do HA (local sempre que possível);
o SmartThings fica só como ponte para os produtos que não tiverem alternativa. Home Assistant + Domo, no mesmo PC:

```bash
git clone https://github.com/0xfcmartins/domo.git && cd domo
cp .env.example .env          # preencher HA_TOKEN depois de configurar o HA
docker compose up -d
```

1. Abrir `http://<IP-do-servidor>:8123`, criar a conta do Home Assistant.
2. Adicionar as integrações dos aparelhos diretamente no HA: Wi-Fi (Tapo, Shelly, Wallbox, Fox-ESS…) pela
   integração da marca; Zigbee/Z-Wave com um adaptador USB (ZHA / Zigbee2MQTT / Z-Wave JS).
   **SmartThings só se for preciso** para algum produto: desde 15/12/2026 a integração exige o
   *API Developer Plan* pago da Samsung (~4,99 $/mês) e um token pessoal com os escopos de *Applications*.
3. No HA: perfil → Segurança → **Token de acesso de longa duração** → copiar para `HA_TOKEN` no `.env`.
4. `docker compose up -d domo` e abrir o tablet em `http://<IP-do-servidor>:3000`.
5. Em `http://<IP-do-servidor>:3000/admin` → **Home Assistant**: confirmar "ligado", depois em
   **Dispositivos** escolher a entidade de cada dispositivo (ex.: `cover.portao` → Portão da Garagem),
   ou **Importar** entidades novas (ficam no tablet, sem posição no 3D).

Documentação oficial: [integrações do HA](https://www.home-assistant.io/integrations/) · [ZHA](https://www.home-assistant.io/integrations/zha/) · [integração SmartThings](https://www.home-assistant.io/integrations/smartthings/) ·
[tokens de longa duração](https://developers.home-assistant.io/docs/auth_api/#long-lived-access-token).

### SmartThings sem a API paga (rotinas → gancho local)

O que só existe na SmartThings (ex.: máquina Bespoke AI, cuja IA vive na app) entra sem o plano pago:
uma **rotina** da app chama, através do driver Edge comunitário **Web Requestor** instalado no hub
Aeotec, um URL local deste servidor (`/api/hook/<token>/<chave>/<valor>`). O `/admin` → **SmartThings**
tem os URLs prontos e um botão para testar. O token fica em `config/local.json` (gerado no 1.º arranque).
A máquina mostra a fase (a lavar / a secar / pronta + hora) e o cartão abre a app SmartThings no Android
(ou my.smartthings.com no PC). Uma tomada com medição ligada ao HA também serve para "a trabalhar / pronta".

Testes sem mexer na configuração do servidor real: `CONFIG_DIR=/tmp/x ST_SESSION=/tmp/x/s.json PORT=3011 node server.js`.

### SmartThings web (`lib/stweb.js`, uso pessoal)

Alternativa aos ganchos: o servidor usa a sessão da versão web (my.smartthings.com) — a mesma ligação
socket.io da página — para ler todos os aparelhos, receber os eventos em tempo real e **enviar comandos**
(trancar/destrancar, abrir/fechar portão e cortinas, ligar/desligar, aspirador, pausar/retomar a máquina),
exatamente como a página my.smartthings.com faz. Nos cartões, um aparelho SmartThings comporta-se como um do HA.
1. `node scripts/st-login.js` abre um Chrome; inicias sessão à mão (2FA incluído). Os cookies ficam em
   `config/st-profile/session.json` (0600, fora do git). A palavra-passe não é guardada.
2. Reinicia o servidor (ou `/admin` → SmartThings → **Voltar a ligar**). Os aparelhos ligam-se aos do
   dashboard pelo nome; muda-se no `/admin`. Um dispositivo com entidade HA usa o HA.
3. Sessão expirada → o `/admin` avisa e o servidor para (não tenta de novo sozinho); repete o passo 1.

Não é uma API oficial: vai contra os termos da SmartThings (risco: bloqueio da conta) e pode deixar de
funcionar se a página mudar. Definição de teste **Só o que está na SmartThings** (`stOnly`) no tablet.

### Como funciona a ponte HA (`lib/ha.js`)

- WebSocket `/api/websocket`: estados iniciais + `state_changed` em tempo real (religa com espera
  crescente até 60 s); sem WebSocket no Node, lê `/api/states` a cada 5 s.
- Comandos por REST `/api/services/<domínio>/<serviço>`: `cover` → abrir/fechar, `lock` → trancar/destrancar,
  `vacuum` → aspirar/base, `light`/`switch`/`climate`/`water_heater`… → ligar/desligar. Se o HA falhar,
  o pedido do tablet recebe 502 e o cartão volta atrás.
- `unavailable`/`unknown` no HA → dispositivo offline. Potência e temperatura podem vir de outras
  entidades (`powerEntity`, `tempEntity`).
- As ligações e importações ficam em `config/local.json` (fora do git). O token nunca sai do servidor
  (o SSE só leva o estado da ligação).
- `ADMIN_PIN` no `.env` obriga a PIN para alterações no `/admin` (leitura livre na LAN).

A pasta `./config` é montada em `/app/config` e tem de poder ser escrita pelo uid 1000: o servidor
grava lá `settings.json`. Sem permissão de escrita, as definições do tablet não ficam guardadas.

## O que tem

- **Maquete 3D procedural** a partir da planta T3XL|C (R/C, Piso 2, Piso 3) e das fotos da moradia
  concluída: fachada verde-sálvia, soalho nogueira, porcelânico no R/C, escada reta empilhada, suíte com
  cabeceira estofada, sala com mesa oval e parede da escada em nogueira.
- **Vista "Casa"** com a casa completa e empena poente semitransparente; transições animadas entre pisos.
  Os pisos por baixo do escolhido ficam como base esbatida e não respondem a toques.
- **Abertura** no arranque: os pisos encaixam um a um, de lados diferentes, e a cobertura fecha; depois
  a vista passa à última escolhida nesse aparelho (guardada no browser, cada aparelho tem a sua). Com
  "reduzir movimento" ativo no sistema, os pisos só pousam, já na vista guardada.
- **UI tablet** (Outfit, vidro fumado, acentos lima): energia, clima, dispositivos por piso, cenas,
  etiquetas flutuantes presas ao 3D, meteorologia IPMA (via servidor, cache 30 min).
- **Modo ambiente** (proteção de ecrã) após 3 min sem toques: relógio + widgets; à noite fica parado e escuro.
- **Sem dados inventados:** cada dispositivo mostra de onde vem o estado — **HA** (estado e comandos),
  **SmartThings** (sessão web, estado e comandos) — ou **Sem ligação**. Só o que está no HA ou na SmartThings
  aparece no tablet (e no modelo 3D); os ganchos antigos já não fazem aparecer aparelhos.
  Aceitam comandos os ligados ao HA ou à SmartThings. Clima e energia mostram "—" / "sem dados" até haver sensores.
- **Dispositivos:** os que estão na SmartThings e os **planeados** (máquinas, TVs, Xiaomi, luzes, AC, estores,
  bateria, tomadas) — estes só aparecem no `/admin`; um planeado que ganha ligação (HA, SmartThings pelo
  nome) passa sozinho para o tablet.
- **Acesso rápido:** os dispositivos com `"quick": true` em `config/devices.json`. Os que têm
  `"hold": true` (porta e portão) pedem um toque longo, com anel de progresso.

### Comandos

Os aparelhos do HA recebem o comando pelo `lib/ha.js`; os da SmartThings, pela sessão web (`lib/stweb.js`).
Um comando só devolve 200 depois de o aparelho confirmar; se falhar, o tablet desfaz o estado e mostra o motivo.
O que não tem ligação a nenhum dos dois não aparece no tablet (fica "planeado" no `/admin`).

## Desempenho

- Geometria estática fundida por material (~1400 → 35–120 draw calls).
- Render a pedido (0 frames em repouso), resolução adaptativa (1× em movimento, nativa em repouso).
- Sombras estáticas; oclusão ambiente (GTAO) só no frame final em repouso.
- Perfil leve automático em ecrãs táteis (sem blur nos painéis, sem luzes pontuais na vista "Casa").
- Luz conforme a hora do dia (`?hour=22` para testar a noite).

## Parâmetros de URL úteis

| Parâmetro | Efeito |
|---|---|
| `?stats=1` | contador de FPS / draw calls / tamanho real do ecrã |
| `?floor=1\|2\|3\|all` | vista inicial (sem ele, a última usada no aparelho) |
| `?anim=0` | sem abertura nem transições animadas |
| `?from=1&to=all&animt=0.4` | congela uma transição a 40 % (`?animt=` sozinho congela a abertura); na consola, `__tr.seek(0.6)` e `__tr.play()` |
| `?focus=<id>` | aproxima a câmara a um dispositivo (id de `config/devices.json`) |
| `?settings=1` | abre já as definições |
| `?quality=low\|high` | força o perfil de qualidade |
| `?ao=0` | desliga a oclusão ambiente |
| `?ambient=1` · `?idle=20` | pré-visualiza / encurta a espera do modo ambiente |
| `?wxdemo=1` | meteorologia de demonstração |
| `?view=top` | planta vista de cima |
| `?wx=chuva\|trovoada\|neve\|nevoeiro\|nublado\|sol` | força o tempo no 3D (também em ⚙️ › Simulação do tempo) |
| `?demo=1` | liga/desliga todos os dispositivos a cada 8 s, só nesse ecrã (testar animações; inclui energia simulada) |
| `?sim=1` | energia simulada (6,55 kWp) no tablet/operador e no `/admin`, até haver inversor/contador |
| `?debug=1` | mostra os erros de JavaScript no ecrã (tablet) |

## Estrutura

```text
server.js              servidor HTTP + API REST + SSE + /api/weather (IPMA) + /api/admin
lib/ha.js              ponte Home Assistant (WebSocket + REST, sem dependências)
config/local.json      ligações HA, dispositivos importados e ajustes do /admin (fora do git)
public/admin.html      /admin (+ css/admin.css, js/admin.js)
config/devices.json    dispositivos (sem estados: vêm do HA / SmartThings / rotinas) + planeados
config/settings.json   definições do tablet (criado pelo servidor; fora do git)
public/index.html      interface
public/css/domus.css   estilos (paisagem, retrato, modo ambiente)
public/js/app.js       cena, câmara, UI, render a pedido, modo ambiente
public/js/house-builder.js  geometria procedural da moradia
public/js/textures.js  texturas procedurais
public/vendor/         three.js r172 + fonte Outfit (offline)
```

## API

| Pedido | Efeito |
|---|---|
| `GET /api/state` | estado completo: dispositivos, clima e definições do tablet |
| `GET /api/events` | SSE: o estado completo a cada mudança |
| `POST /api/device/<id>` | liga/desliga um dispositivo |
| `POST /api/climate` | clima (modo e temperatura) |
| `POST /api/settings` | grava as definições do tablet (só chaves conhecidas) em `config/settings.json` |
| `GET /api/weather` | meteorologia IPMA (cache de 30 min) |
| `GET /api/admin/status` · `config` · `entities[?refresh=1]` · `log` | estado do servidor e do HA, entidades HA, registo |
| `POST /api/admin/map` | `{ key, entity\|null, powerEntity?, tempEntity? }` liga um dispositivo a uma entidade |
| `POST /api/admin/import` · `remove` | `{ entity, key, name, room, floor, type }` / `{ key }` |
| `POST /api/admin/device` | ajustes `{ key, name?, room?, planned?, quick?, hold?, offline? }` |
| `GET\|POST /api/hook/<token>/<key>/<valor>` | gancho local legado: guarda o estado mas não liga o aparelho ao tablet (ex.: `maquina_roupa/done`, `porta_entrada/locked`) |
| `GET /api/admin/hooks` · `POST /api/admin/hook-token` | URLs prontos a copiar / gerar token novo |

A qualidade gráfica e a oclusão ambiente do PC ficam só no browser do PC; as do tablet
(`tabletQuality`, `tabletAo`) são definições partilhadas e o tablet recarrega quando a qualidade muda.

## Próximos passos

- Ligar no `/admin` as entidades do HA à medida que as integrações forem instaladas (Roborock, TVs, Zigbee, Fox-ESS).
- Energia real (Fox-ESS / contador) e deteção de animais (Frigate); passar a porta e o portão da SmartThings para o HA.
- HTTPS na rede da casa (proxy local) para instalar o Domo como app e manter o ecrã ligado sem quiosque.

## Produção

- **Segurança na LAN:** os pedidos que mudam alguma coisa (`POST /api/*`) têm de ser JSON e, se o browser
  indicar a origem, da própria casa — uma página de outro site aberta num telemóvel da casa não consegue
  abrir a porta. A porta e o portão (`secure`) nunca alternam às cegas: exigem `state: true/false`.
  Os ganchos (`/api/hook/…`) usam o token próprio. O PIN do `/admin` (`ADMIN_PIN`) é comparado em tempo constante.
- **Robustez:** um erro numa rota devolve 500 e fica no registo do `/admin`; o servidor não cai.
  Corpos JSON limitados a 64 KB.
- **Saúde:** `GET /api/health` (usado pelo `HEALTHCHECK` do Docker).
- **Tablet:** indicador de ligação quando o servidor cai (o tablet volta a ligar sozinho). Ecrã inteiro
  (`manifest.webmanifest`, ícones em `public/icons/`) e ecrã sempre ligado (Wake Lock) só funcionam com
  HTTPS; por `http://<IP>:3000` quem trata disso é o browser de quiosque (ex.: Fully Kiosk Browser).
- **Testes:** `npm test` arranca o servidor com configuração temporária, sem HA nem SmartThings.
- **Emparelhamento:** cada tablet e telemóvel entra uma vez com o PIN da casa e recebe uma chave própria
  (cookie `domo`, só o hash fica em `config/auth.json`). Sem chave, a API devolve 401. O PIN gerado aparece
  no registo do servidor e em `config/auth.json`; fixa-o com `ADMIN_PIN` no `.env`. Telemóveis emparelhados não
  abrem a porta nem o portão, a não ser que o `/admin` → **Ecrãs emparelhados** o permita.

## Operação

| Tarefa | Como |
|---|---|
| Emparelhar um ecrã | abre `http://<IP>:3000`, escreve o PIN (o telemóvel usa a mesma página) |
| Revogar um ecrã perdido | `/admin` → Ecrãs emparelhados → **Revogar** |
| Trocar o PIN | apaga `pin` em `config/auth.json` (ou muda `ADMIN_PIN`) e reinicia; os ecrãs já emparelhados mantêm-se |
| Renovar a sessão SmartThings | `node scripts/st-login.js`, depois `/admin` → SmartThings → **Voltar a ligar** |
| Cópias de segurança | diárias, em `config/backups/AAAA-MM-DD/` (7 dias; sem `st-profile`); para repor, copia os ficheiros de volta com o servidor parado |
| Ficheiro de config corrompido | o servidor recupera o `.bak` sozinho e guarda o estragado como `.corrupt-<hora>` |
| Posicionar aparelhos no 3D | `?posicionar=1` no tablet |
| Telemóvel | a mesma página; o layout vertical ativa-se sozinho (iPhone, Android, Flip 5 aberto ou dobrado) |

