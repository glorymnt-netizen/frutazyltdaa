// Lê a foto da ficha de produção com o Claude e devolve os campos em JSON.
// A chave da API fica guardada como segredo: firebase functions:secrets:set ANTHROPIC_API_KEY
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {defineSecret} = require('firebase-functions/params');
const Anthropic = require('@anthropic-ai/sdk');
const admin = require('firebase-admin');
admin.initializeApp();
const KEY = defineSecret('ANTHROPIC_API_KEY');

exports.lerFicha = onCall({region: 'southamerica-east1', secrets: [KEY], memory: '512MiB', timeoutSeconds: 120}, async req => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Entre no app primeiro.');
  const perfil = (await admin.firestore().doc('usuarios/' + req.auth.uid).get()).data();
  if (!perfil || !perfil.ativo) throw new HttpsError('permission-denied', 'Conta sem acesso.');
  const {imagem, prompt} = req.data || {};
  if (!imagem || imagem.length > 8e6) throw new HttpsError('invalid-argument', 'Foto ausente ou grande demais.');

  const client = new Anthropic({apiKey: KEY.value()});
  const msg = await client.beta.messages.create({
    model: 'claude-opus-5-5',
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{role: 'user', content: [
      {type: 'image', source: {type: 'base64', media_type: 'image/jpeg', data: imagem}},
      {type: 'text', text: String(prompt || '').slice(0, 4000)}
    ]}]
  });
  if (msg.stop_reason === 'refusal') throw new HttpsError('failed-precondition', 'Não foi possível ler esta foto.');
  const texto = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const m = texto.match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : {}; } catch { return {}; }
});
