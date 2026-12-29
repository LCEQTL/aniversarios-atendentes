// Robô de aniversários: lê a lista criptografada e avisa no Teams.
// Os logs do GitHub Actions são públicos: nunca escrever nome de ninguém aqui.
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const ARQ_LISTA = 'dados/lista.json';
const ARQ_ENVIADOS = 'dados/enviados.json';
const FUSO = 'America/Fortaleza';
const DIA_MS = 86400000;
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

const b64 = (s) => Uint8Array.from(Buffer.from(s, 'base64'));
const dois = (n) => String(n).padStart(2, '0');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// Datas sempre como meia-noite UTC, só para fazer conta de dia.
export function hojeNoFuso(agora = new Date()) {
  const [a, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(agora).split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d));
}
const mais = (data, n) => new Date(data.getTime() + n * DIA_MS);
const iso = (data) => data.toISOString().slice(0, 10);
const ddmm = (data) => `${dois(data.getUTCDate())}/${dois(data.getUTCMonth() + 1)}`;
const bissexto = (a) => (a % 4 === 0 && a % 100 !== 0) || a % 400 === 0;

export function aniversariantesEm(pessoas, data) {
  const d = data.getUTCDate();
  const m = data.getUTCMonth() + 1;
  // Quem nasceu em 29/02 é avisado em 28/02 nos anos sem dia 29.
  const inclui29 = d === 28 && m === 2 && !bissexto(data.getUTCFullYear());
  return pessoas.filter((p) => p.mes === m && (p.dia === d || (inclui29 && p.dia === 29)));
}

function linhas(pessoas, datas, comData) {
  return datas.flatMap((data) =>
    aniversariantesEm(pessoas, data).map((p) => {
      const quando = comData ? `${SEMANA[data.getUTCDay()]}, ${ddmm(data)}: ` : '';
      return `${quando}<b>${esc(p.nome)}</b> (${esc(p.agencia)})`;
    }));
}

const montar = (titulo, itens, link) =>
  `<b>${titulo}</b><br>${itens.join('<br>')}` + (link ? `<br><br><a href="${esc(link)}">Gerar o card</a>` : '');

export function mensagemDoDia(pessoas, hoje, link) {
  const sexta = hoje.getUTCDay() === 5;
  const datas = sexta ? [hoje, mais(hoje, 1), mais(hoje, 2)] : [hoje];
  const itens = linhas(pessoas, datas, sexta);
  if (!itens.length) return null;
  const temHoje = aniversariantesEm(pessoas, hoje).length > 0;
  const temFds = sexta && itens.length > aniversariantesEm(pessoas, hoje).length;
  const titulo = temHoje && temFds ? `Aniversariantes de hoje (${ddmm(hoje)}) e do fim de semana`
    : temHoje ? `Aniversariantes de hoje (${ddmm(hoje)})`
    : 'Aniversariantes do fim de semana';
  return montar(titulo, itens, link);
}

// Na segunda: da próxima segunda até o domingo seguinte.
export function mensagemDaSemana(pessoas, segunda, link) {
  const datas = Array.from({ length: 7 }, (_, i) => mais(segunda, 7 + i));
  const itens = linhas(pessoas, datas, true);
  if (!itens.length) return null;
  return montar(`Aniversariantes da semana que vem (${ddmm(datas[0])} a ${ddmm(datas[6])})`, itens, link);
}

export async function abrirLista(pacote, frase) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(frase.trim().normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  const chave = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: b64(pacote.salt), iterations: pacote.iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const aberto = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(pacote.iv) }, chave, b64(pacote.dados));
  return JSON.parse(new TextDecoder().decode(aberto)).pessoas;
}

async function enviar(url, text) {
  let r;
  try {
    r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
  } catch {
    throw new Error('Não consegui conectar no flow. Confira o secret TEAMS_WEBHOOK_URL.');
  }
  if (!r.ok) throw new Error(`O flow do Teams recusou a mensagem (HTTP ${r.status}).`);
}

async function main() {
  const { TEAMS_WEBHOOK_URL: url, CHAVE_LISTA: frase, MODO: modo = 'normal', LINK_DASH: link = '' } = process.env;
  if (!url?.trim()) throw new Error('Falta o secret TEAMS_WEBHOOK_URL.');
  if (!frase?.trim()) throw new Error('Falta o secret CHAVE_LISTA.');

  let pacote;
  try { pacote = JSON.parse(await readFile(ARQ_LISTA, 'utf8')); }
  catch { throw new Error('Não achei a lista. Cadastre as pessoas pelo dash primeiro.'); }

  let pessoas;
  try { pessoas = await abrirLista(pacote, frase); }
  catch { throw new Error('A frase do secret CHAVE_LISTA não abre a lista. Tem que ser a mesma do dash.'); }

  if (modo === 'teste') {
    await enviar(url.trim(), `<b>Teste do robô de aniversários</b><br>Abri a lista e encontrei ${pessoas.length} pessoas.`);
    console.log('Mensagem de teste enviada.');
    return;
  }

  const hoje = hojeNoFuso();
  const semana = hoje.getUTCDay();
  if (semana === 0 || semana === 6) { console.log('Fim de semana: nada a fazer.'); return; }

  let log = {};
  try { log = JSON.parse(await readFile(ARQ_ENVIADOS, 'utf8')); } catch { /* primeira vez */ }
  const registrar = async (campo) => {
    log[campo] = iso(hoje);
    await writeFile(ARQ_ENVIADOS, JSON.stringify(log, null, 2) + '\n');
  };

  if (semana === 1 && log.semana !== iso(hoje)) {
    const msg = mensagemDaSemana(pessoas, hoje, link);
    if (msg) await enviar(url.trim(), msg);
    // Registra mesmo sem aniversariante: garante um commit por semana.
    await registrar('semana');
    console.log(msg ? 'Aviso da semana enviado.' : 'Ninguém na semana que vem.');
  }

  if (log.dia !== iso(hoje)) {
    const msg = mensagemDoDia(pessoas, hoje, link);
    if (msg) { await enviar(url.trim(), msg); await registrar('dia'); }
    console.log(msg ? 'Aviso do dia enviado.' : 'Ninguém para avisar hoje.');
  } else {
    console.log('O aviso de hoje já tinha sido enviado.');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error('ERRO: ' + e.message); process.exitCode = 1; });
}
