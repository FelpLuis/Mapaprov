# Mapaprov · Fiber 3D

Projetista de redes FTTH em **mapa 3D interativo** da cidade de **Cubatão/SP**, integrado aos
projetos **KML/KMZ do IXC Fiber Docs**. Endereço de produção: **https://mapa.noc.updown.com.br**

Site 100% estático (HTML + JavaScript), sem banco de dados e sem build: basta servir a pasta `public/`.

## O que tem

**Mapa da cidade em 3D**
- Ruas, quadras, nomes e **prédios 3D** do OpenStreetMap (OpenFreeMap)
- **Imagem de satélite** (Esri World Imagery)
- **Relevo 3D** (Serra do Mar) com exagero ajustável
- **Limite municipal oficial** do IBGE (código 3513504)
- **Bairros** de Cubatão e **postes** mapeados no OpenStreetMap (importa os postes da área visível)
- Busca de endereço (Nominatim) e de elementos do projeto
- Atalhos para **Google Maps, Street View e Google Earth** no ponto selecionado
- **Plantas**: sobreponha uma imagem (PNG/JPG) e ajuste os 4 cantos às ruas; camadas de referência KML/KMZ/GeoJSON

**Visual realista e fotos de rua — sem custo**
- Botão **Realista**: satélite + prédios 3D + relevo com a câmera inclinada
- Botão **Street View** (tecla `S`): clique numa rua ou elemento para ver a **foto real**
  - com o token gratuito do **Mapillary**: a foto abre num painel dentro do mapa, e o mapa mostra a posição e a direção da câmera;
    as ruas com fotos aparecem em verde
  - sem token, ou onde o Mapillary não tem fotos: o **Google Street View** abre numa janela ao lado, reaproveitada
    a cada clique (é o site normal do Google, sem chave e sem custo)
- **Postes reais (Mapillary)**: importa os postes detectados automaticamente nas fotos de rua da área visível
- Opcional, **pago**: Google Photorealistic 3D Tiles e Street View embutido, para quem tiver chave do Google Cloud com faturamento

**3D montado a partir das fotos (fotogrametria)**
- *Camadas → Montar 3D da área visível* (ou *Montar 3D aqui* no painel da foto): une as reconstruções 3D
  que o Mapillary calcula a partir das fotos de rua e desenha a nuvem de pontos colorida (fachadas, postes, rua)
  no mapa, junto com a rede. Botão *3D* no painel da foto mostra a reconstrução dentro do visualizador.
- É uma nuvem de pontos, não uma maquete com textura. Para um 3D fotorrealista de verdade, faça um voo de drone
  e processe no WebODM (veja *Modelos 3D próprios*).
- Fotos do Google Street View não podem ser baixadas nem unidas (proibido pelos termos do Google).

**Projeto de rede**
- Elementos: **POP/OLT, CEO (caixa de emenda), CTO (caixa de atendimento), poste, reserva técnica, cliente/ONU** e marcador
- **Lançamento de cabos** de poste em poste (backbone, distribuição e drop; 1 a 288 FO; aéreo ou subterrâneo), com encaixe automático em postes/caixas e criação de postes nos vértices
- Cabos aéreos em 3D na altura do poste e com **catenária**; caixas instaladas nos postes
- **Drop**: da CTO até o cliente (cria o cliente), com ocupação de portas da CTO
- **Diagrama de fusões** por caixa: fibras com **código de cores ABNT** (tubos loose), splitters 1x2…1x64, fusão sequencial automática
- **Orçamento óptico estimado** (POP → caixa) e lista de sinal das CTOs
- **Lista de materiais** (caixas, splitters, metragem de cabo com reservas e catenária, ancoragens/suspensões, fusões) com exportação CSV
- Desfazer/refazer, salvamento automático no navegador, arquivo de projeto `.json`

**Integração com o IXC Fiber Docs**
- **Importar**: no IXC, abra o projeto em *Fiber Docs* e exporte em KML/KMZ; no Fiber 3D use *Projeto → Importar KML/KMZ*.
  Os itens são classificados pelo nome/pasta (CTO, CEO, POP/OLT, poste, reserva, cliente, drop, backbone, “12FO”…),
  campos do ExtendedData com o mesmo nome (ex.: `portas`, `modelo`) são aproveitados e os vértices dos cabos a até 3 m
  de um elemento são ligados a ele.
- **Cores do KMZ**: cada CTO/CEO mantém a cor do ícone do KMZ (ex.: a cor da PON). A cor é lida do estilo do ícone,
  do nome do ícone padrão do Google (`grn-blank.png`, `ylw-pushpin.png`…) ou da própria imagem PNG dentro do KMZ.
  A PON vem do campo `PON` dos dados ou da pasta com "PON" no nome; no painel da caixa dá para trocar a cor e aplicá-la
  às outras caixas da mesma PON. A exportação em KMZ grava essas cores.
- **Exportar**: KMZ/KML organizado em pastas por tipo (abre no Google Earth e pode ser importado no Fiber Docs) e GeoJSON.

> A leitura é feita a partir do arquivo exportado: o Fiber Docs fica atrás do login do IXC e não foi acessado
> diretamente. Se algum tipo vier classificado errado, ajuste o nome das pastas no IXC ou troque o tipo no painel
> de propriedades.

## Chaves de API

O mapa funciona sem nenhuma chave. As chaves só liberam extras:

| Chave | Custo | Libera |
|---|---|---|
| **Mapillary** (recomendada) | grátis, sem cartão | fotos de rua dentro do mapa, ruas com foto em verde, postes detectados |
| Google Maps Platform | exige cartão/faturamento | prédios 3D fotorrealistas e Street View embutido |

**Mapillary**: crie uma conta em https://www.mapillary.com, abra https://www.mapillary.com/dashboard/developers,
clique em *Register application* (nome “Fiber 3D”, marque a permissão de leitura) e copie o **Client Token** (começa com `MLY|`).

Para a equipe toda usar as mesmas chaves, crie no servidor o arquivo `public/config.json` (ele fica fora do git):
```bash
sudo cp /opt/mapaprov/deploy/config.example.json /opt/mapaprov/public/config.json && sudo nano /opt/mapaprov/public/config.json
```
Deixe vazio (`""`) o que não for usar. Também é possível digitar as chaves em *Camadas → Chaves de API*
(ficam só naquele navegador).

> A cobertura e a data das fotos dependem de onde o Mapillary e o Google já fotografaram em Cubatão.
> Qualquer pessoa pode contribuir com o Mapillary gravando as ruas com o app no celular — fotos novas da equipe
> de campo passam a aparecer no mapa.

## Modelos 3D próprios (drone + WebODM, gratuito)

O jeito de ter Cubatão em 3D fotorrealista sem pagar API é um levantamento com drone:

1. Voe a área com um drone (missão em grade, fotos com ~75% de sobreposição, câmera a 45° para as fachadas).
2. Processe as fotos no **WebODM** (gratuito: https://github.com/OpenDroneMap/WebODM) com a opção **3d-tiles** ligada.
3. Copie a pasta `3d_tiles` gerada para o servidor:
   ```bash
   sudo mkdir -p /opt/mapaprov/public/modelos && sudo cp -r 3d_tiles /opt/mapaprov/public/modelos/centro
   ```
4. No mapa, em *Camadas → Modelos 3D próprios*, adicione `modelos/centro/tileset.json`.
   Para a equipe toda ver, coloque no `config.json`:
   `"models": [{ "name": "Centro", "url": "modelos/centro/tileset.json" }]`

A pasta `public/modelos/` fica fora do git.

## Uso (layout no estilo Google Earth)

- **Barra lateral esquerda**: Pesquisar, **Projetos** (árvore de pastas como os "Locais" do Google Earth),
  **Estilo** (Mapa / Satélite / Realista 3D), **Camadas** (3D das fotos, modelos de drone, dados da cidade, plantas),
  **Materiais**, Ajuda e Ajustes (chaves de API).
- **Projetos**: marque/desmarque para mostrar ou ocultar pastas e itens; **clique** seleciona, **duplo clique** voa até o item,
  **botão direito** abre o menu (voar até, propriedades, diagrama de fusões, foto da rua, ocultar, excluir).
- **Vários projetos ao mesmo tempo**: cada KML/KMZ aberto com *+ Abrir KML/KMZ* vira uma pasta própria em Projetos.
  O projeto ★ (ativo) recebe os itens desenhados; botão direito na pasta para tornar ativo, renomear, exportar
  só aquele projeto, ocultar ou fechar. Abrir de novo um arquivo que já está aberto não duplica nada.
- **Ícones personalizados**: *Estilo → Ícones por tipo* (ex.: toda CEO com o ícone de caixa de emenda) ou, num item,
  *Ícone no mapa → Trocar*. Há uma biblioteca pronta (caixa de emenda, CTO, splitter, POP/OLT, armário, DIO, poste,
  reserva, cliente, ONU, prédio, torre…) desenhada na cor da PON, os **ícones do IXC** (incluindo os que vêm no KMZ)
  e a opção de **enviar sua própria imagem**. *Usar os ícones que vieram no KMZ* aplica os ícones do IXC por tipo.
  O KMZ exportado leva os ícones junto.
- **Análises** (barra lateral): **viabilidade** (clique no endereço → CTOs mais próximas com portas livres, distância,
  drop estimado, PON e sinal; "+ drop" cria o cliente e o drop), **localizar rompimento (OTDR)** (cabo + ponta + distância
  medida → ponto provável no mapa, somando catenária, excesso da fibra e reservas técnicas) e **ocupação das CTOs**
  (lotadas, 80%+, vazias; exporta CSV).
- **Tabela de atributos** (barra lateral → Tabela): elementos e cabos com ordenação, filtro, edição direta e exportação CSV.
- **Camadas externas WMS/XYZ** (Camadas): planta da prefeitura, IBGE ou qualquer servidor de mapas.
- **Importar postes/pontos** de CSV (latitude/longitude ou este/norte UTM), GeoJSON ou Shapefile (.zip, reprojeta pelo .prj).
- **Medir distância ou área**; **coordenadas UTM (SIRGAS 2000)** no rodapé; a busca aceita coordenadas decimais,
  graus/minutos/segundos e UTM ("23K 354899 7357099").
- **Exportar imagem do mapa (PNG)** e **imprimir/salvar PDF** com título, data, coordenada, norte, legenda e escala.
- **Ligar cabos já lançados às caixas**: no painel da CTO/CEO, *Conectar cabo* e clique no cabo (se ele passa perto,
  ganha um ponto na caixa; se termina perto, é estendido até ela). O painel sugere os cabos que passam a até 30 m e
  ainda estão soltos (*ligar*); cada cabo ligado tem *desligar*. Em lote: *Projetos → … → Ligar às caixas os cabos que
  passam a até 5 m*. No diagrama de fusões: *Entrada SPL* (fibra do cabo → entrada do splitter) e *Drops → saídas do SPL*
  (anota a porta no cliente).
- **Equipamentos e conexões do POP**: no painel do POP (ou botão direito), adicione **OLT** (placas × PONs + uplinks),
  **DIO** (traseira/frente), **switch**, **roteador**, **splitter**, **conversor de mídia** e outros. Clique numa porta e
  depois na outra para conectar: fibra do cabo externo → DIO = **fusão**; portas ópticas = **cordão óptico**; ethernet =
  **cabo de rede**; também **DAC/AOC**. Clique numa porta ligada para ver o **caminho completo** (ex.: OLT PON 1 → cordão →
  DIO frente 1 ↔ traseira 1 → fusão → cabo F1). Equipamentos e cordões entram na lista de materiais.
- **Mover itens**: com *Selecionar* (V), arraste qualquer pino, caixa ou poste (os cabos acompanham). Solta uma
  CTO/CEO/reserva em cima de um poste e ela se instala nele. `Esc` durante o arrasto cancela. Também há
  *botão direito → Mover para…*.
- **Barra de ferramentas no topo**: selecionar, POP, CEO, CTO, poste, reserva, cliente, marcador, cabo, drop, medir,
  foto da rua, desfazer/refazer.
- **Botão direito no mapa**: adicionar qualquer elemento naquele ponto, lançar cabo, medir, foto da rua,
  montar 3D das fotos, copiar coordenadas.
- **Canto inferior direito**: bússola (clique = norte para cima), 2D/3D, **bonequinho** (arraste até uma rua para ver a foto),
  zoom e tela cheia.
- **Rodapé**: altitude da câmera e coordenadas do cursor (graus, minutos e segundos), como no Google Earth.

| Tecla | Ação |
|---|---|
| `V` | Selecionar / mover (arraste o elemento selecionado) |
| `K` | Lançar cabo — clique de poste em poste; duplo clique ou `Enter` conclui; botão direito desfaz ponto |
| `D` | Drop para cliente |
| `P` `E` `C` `O` `R` `L` `M` | POP, CEO, CTO, Poste, Reserva, Cliente, Marcador |
| `N` | Medir distância |
| `S` | Foto da rua no ponto clicado |
| `Del` | Excluir seleção |
| `Ctrl+Z` / `Ctrl+Y` | Desfazer / refazer |
| Botão direito + arrastar | Girar e inclinar o 3D |

Cabo selecionado: arraste os pontos brancos; `Shift+clique` no cabo insere ponto; `Alt+clique` em um ponto remove.

As inclusões e edições **só são gravadas quando você clica em "Salvar edições"** (barra de ferramentas ou `Ctrl+S`); até lá ficam pendentes (o rodapé mostra quantas) e "Descartar" volta ao último salvamento. O navegador avisa se você tentar fechar com edições pendentes. O projeto fica salvo **no navegador de quem está usando** (IndexedDB, sem o limite de ~5 MB de antes; o projeto antigo é migrado sozinho). *Projetos → … → Remover pontos e cabos duplicados* limpa o que ficou repetido de importações anteriores. Para guardar ou compartilhar, use *Projetos → … → Salvar arquivo do projeto* ou exporte em KMZ.

## Instalação no servidor (190.111.110.13)

1. **DNS**: crie o registro `A` de `mapa.noc.updown.com.br` apontando para `190.111.110.13`.

2. **Código**:
   ```bash
   sudo git clone https://github.com/FelpLuis/Mapaprov.git /opt/mapaprov
   ```

3. **Caddy** (o mesmo que já atende `tv.updown.com.br`): acrescente o conteúdo de
   `deploy/Caddyfile.mapa.noc.updown.com.br` ao `/etc/caddy/Caddyfile` e recarregue:
   ```bash
   sudo caddy validate --config /etc/caddy/Caddyfile && sudo systemctl reload caddy
   ```
   O Caddy emite o certificado HTTPS sozinho (portas 80 e 443 precisam estar abertas).
   Se o servidor usar Nginx, use `deploy/nginx-mapa.noc.updown.com.br.conf`.

4. **Após atualizar para a versão com modo realista**, recopie a configuração (o CSP mudou) e recarregue:
   ```bash
   sudo cp /opt/mapaprov/deploy/nginx-mapa.noc.updown.com.br.conf /etc/nginx/sites-available/mapa.noc.updown.com.br && sudo nginx -t && sudo systemctl reload nginx
   ```
   Se o HTTPS já estava ativo, reaplique o certificado existente no arquivo novo:
   ```bash
   sudo certbot --nginx -d mapa.noc.updown.com.br --redirect --reinstall
   ```

5. **Atualizar** depois:
   ```bash
   cd /opt/mapaprov && sudo git pull
   ```

O cabeçalho `Content-Security-Policy` dos arquivos de deploy libera apenas os serviços de mapa usados.
Se trocar alguma fonte em `public/js/config.js`, atualize o CSP também.

## Teste local

```bash
python3 -m http.server 8080 -d public
```
e abra http://localhost:8080

## Fontes de dados e licenças

- Mapa base: © OpenStreetMap contributors, via [OpenFreeMap](https://openfreemap.org)
- Satélite: Esri World Imagery (Esri, Maxar, Earthstar Geographics)
- Relevo: Mapzen/AWS Terrain Tiles
- Limite municipal: IBGE — Malha Municipal
- Modo realista: Google Photorealistic 3D Tiles e Street View (© Google, exige chave); Mapillary (CC BY-SA)
- Bibliotecas incluídas em `public/vendor/`: MapLibre GL JS 5.6 (BSD-3), deck.gl 9.1 (MIT), decodificador Draco (Apache-2.0), JSZip 3.10 (MIT/GPLv3)
