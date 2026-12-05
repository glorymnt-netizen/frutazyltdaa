# Frutazzy Produção: como colocar no ar

App do relatório de produção, feito para celular e computador, com login próprio e funcionamento sem internet.

## O que está nesta pasta
- `index.html`, `app.js`, `config.js`, `manifest.webmanifest`, `icon.svg`, `sw.js`: o aplicativo
- `firestore.rules`: quem pode ler e escrever cada coisa
- `functions/`: leitura da foto da ficha com IA (opcional, precisa do plano Blaze)
- `firebase.json`, `.firebaserc`: configuração do Firebase (projeto `frutazzy-7cfa2`)

## No console do Firebase (uma vez só)
1. **Authentication** > Começar > **E-mail/senha** > Ativar > Salvar.
2. **Firestore Database** > Criar banco de dados > local `southamerica-east1 (São Paulo)` > modo de produção.
3. (Opcional, para ler foto) **Upgrade** para o plano Blaze.

## Publicar (no computador, precisa do Node.js instalado)
```
npm install -g firebase-tools
firebase login
cd pasta-do-app
firebase deploy --only hosting,firestore
```
O app fica em **https://frutazzy-7cfa2.web.app** e o guia de instalação em **https://frutazzy-7cfa2.web.app/instalar.html**.

Leitura de foto (depois do Blaze, com uma chave da API do Claude de console.anthropic.com):
```
cd functions && npm install && cd ..
firebase functions:secrets:set ANTHROPIC_API_KEY
firebase deploy --only functions
```

## Primeiro uso
1. Abra o link. Como ainda não existe ninguém, aparece **Primeiro acesso**: crie a conta do administrador.
2. Em **Cadastros**: sabores (unidades por caixa, ml, validade), insumos (estoque inicial e mínimo), marcas, linhas, tanques e motivos de parada. Depois as **receitas** de cada sabor.
3. Em **Usuários**: crie a conta de cada funcionário. O app gera a senha para você passar.
4. Instale o app em cada aparelho seguindo o guia **https://frutazzy-7cfa2.web.app/instalar.html** (Android, iPhone e computador). Instalado, ele funciona sem internet.

## Funções de cada pessoa
- **Conferente**: cria e envia relatórios, corrige os devolvidos.
- **Escritório**: vê tudo, aprova ou devolve relatórios, dá baixa no estoque, lança entradas e ajustes, baixa planilhas.
- **Administrador**: tudo isso, mais cadastros, receitas e usuários.
