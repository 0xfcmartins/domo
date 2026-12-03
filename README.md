# Domo · Garden Prestige — Casa E (Valongo)

Dashboard 3D local para a moradia T3XL (Casa E, condomínio Garden Prestige), pensado para um
**tablet de parede de 11"** (Samsung Galaxy Tab A11+, 1280×800 @1.5) servido por um **Raspberry Pi**.
Sem dependências externas em runtime: three.js r172 e a fonte Outfit estão em `public/vendor/`.

## Executar

```bash
node server.js          # Node >= 18, sem npm install
# abrir http://<IP-do-Pi>:3000
```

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

## O que tem

- **Maquete 3D procedural** a partir da planta T3XL|C (R/C, Piso 2, Piso 3) e das fotos da moradia
  concluída: fachada verde-sálvia, soalho nogueira, porcelânico no R/C, escada reta empilhada, suíte com
  cabeceira estofada, sala com mesa oval e parede da escada em nogueira.
- **Vista "Casa"** com a casa completa e empena poente semitransparente; transições animadas entre pisos.
- **UI tablet** (Outfit, vidro fumado, acentos lima): energia, clima, dispositivos por piso, cenas,
  etiquetas flutuantes presas ao 3D, meteorologia IPMA (via servidor, cache 30 min).
- **Modo ambiente** (proteção de ecrã) após 3 min sem toques: relógio + widgets; à noite fica parado e escuro.
- **Dispositivos reais do SmartThings** (portão, Wallbox, porta, AQS Ecoforest, Petkit, câmaras, cortinas,
  Roborock, solar) + dispositivos **planeados** (luzes, AC, estores) só visuais.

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
| `?floor=1\|2\|3\|all` | piso inicial |
| `?quality=low\|high` | força o perfil de qualidade |
| `?ao=0` | desliga a oclusão ambiente |
| `?ambient=1` · `?idle=20` | pré-visualiza / encurta a espera do modo ambiente |
| `?wxdemo=1` | meteorologia de demonstração |
| `?view=top` | planta vista de cima |

## Estrutura

```text
server.js              servidor HTTP + API REST + SSE + /api/weather (IPMA)
config/devices.json    dispositivos (SmartThings reais + planeados)
public/index.html      interface
public/css/domus.css   estilos (paisagem, retrato, modo ambiente)
public/js/app.js       cena, câmara, UI, render a pedido, modo ambiente
public/js/house-builder.js  geometria procedural da moradia
public/js/textures.js  texturas procedurais
public/vendor/         three.js r172 + fonte Outfit (offline)
```

## Próximos passos

Ligação real ao SmartThings no `server.js` (OAuth, estado por polling, execução das cenas reais).
