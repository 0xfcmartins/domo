# Domo · Garden Prestige — Casa E (Valongo)

Dashboard 3D local para a moradia T3XL (Casa E, condomínio Garden Prestige), pensado para um
**tablet de parede de 11"** (Samsung Galaxy Tab A11+, 1280×800 @1.5) servido por um **Raspberry Pi**.
Sem dependências externas em runtime: three.js r172 e a fonte Outfit estão em `public/vendor/`.

## Executar

```bash
node server.js          # Node >= 18, sem npm install
# tablet:   http://<IP-do-Pi>:3000/
# operador: http://<IP-do-Pi>:3000/operador
```

A mesma página serve duas versões:

- **`/` (tablet de parede):** controlo rápido. Acesso rápido (porta, portão, carro, água quente),
  dispositivos do piso, clima e cenas; a energia aparece só como resumo de leitura no topo.
- **`/operador` (PC):** energia completa, animais, dispositivos planeados e definições.

As definições do tablet mudam-se no operador e chegam ao tablet pelo SSE. No tablet não há botão:
abrem com um toque longo de 2 s no relógio.

## Instalar no servidor de casa (Docker)

Home Assistant (ponte para o SmartThings e restantes integrações) + Domo, no mesmo PC:

```bash
git clone https://github.com/0xfcmartins/domo.git && cd domo
cp .env.example .env          # preencher HA_TOKEN depois de configurar o HA
docker compose up -d
```

1. Abrir `http://<IP-do-servidor>:8123`, criar a conta do Home Assistant.
2. Adicionar a integração **SmartThings** (pede uma vez um token pessoal de 24 h em
   account.smartthings.com/tokens, que serve só para instalar a app OAuth na tua conta).
3. No HA: perfil → Segurança → **Token de acesso de longa duração** → copiar para `HA_TOKEN` no `.env`.
4. `docker compose up -d domo` e abrir o tablet em `http://<IP-do-servidor>:3000`.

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
- **Dispositivos reais do SmartThings** (portão, Wallbox, porta, AQS Ecoforest, Petkit, câmaras, cortinas,
  Roborock, solar) + dispositivos **planeados** (luzes, AC, estores) só visuais.
- **Acesso rápido:** os dispositivos com `"quick": true` em `config/devices.json`. Os que têm
  `"hold": true` (porta e portão) pedem um toque longo, com anel de progresso.

### Limitação conhecida

O servidor ainda não envia comandos aos dispositivos SmartThings (`dispatchHardwareCommand` em
`server.js` não tem driver para eles): muda o estado na interface e responde 200. Por isso os avisos
do acesso rápido dizem "pedido enviado" e não confirmam que a porta trancou ou o portão abriu.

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

## Estrutura

```text
server.js              servidor HTTP + API REST + SSE + /api/weather (IPMA)
config/devices.json    dispositivos (SmartThings reais + planeados)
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

A qualidade gráfica e a oclusão ambiente do PC ficam só no browser do PC; as do tablet
(`tabletQuality`, `tabletAo`) são definições partilhadas e o tablet recarrega quando a qualidade muda.

## Próximos passos

Ligação real ao SmartThings no `server.js` (OAuth, estado por polling, execução das cenas reais).
