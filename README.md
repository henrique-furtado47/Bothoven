# 🎵 Bothoven - Bot de Música para Discord

Bot simples de Discord que toca áudio de vídeos do YouTube em canais de voz.

## Pré-requisitos

- [Node.js](https://nodejs.org/) v18+
- Uma aplicação de bot no [Discord Developer Portal](https://discord.com/developers/applications)

## Configuração do Bot no Discord

1. Acesse o [Discord Developer Portal](https://discord.com/developers/applications)
2. Clique em **New Application** e dê um nome
3. Vá em **Bot** no menu lateral e clique em **Reset Token** para gerar um token
4. Copie o token e cole no arquivo `.env`
5. Em **OAuth2 > URL Generator**:
   - Marque os scopes: `bot`, `applications.commands`
   - Marque as permissões: `Connect`, `Speak`, `Send Messages`
6. Use a URL gerada para convidar o bot para seu servidor

## Instalação

```bash
npm install
```

## Configuração

Edite o arquivo `.env` e coloque seu token:

```
DISCORD_TOKEN=seu_token_aqui
```

## Executar

```bash
npm start
```

## Comandos

| Comando                | Descrição                                  |
| ---------------------- | ------------------------------------------ |
| `/play <url ou busca>` | Toca um vídeo do YouTube ou busca por nome |
| `/skip`                | Pula a música atual                        |
| `/stop`                | Para a música e limpa a fila               |
| `/queue`               | Mostra a fila de músicas                   |
| `/pause`               | Pausa a música atual                       |
| `/resume`              | Retoma a música pausada                    |
