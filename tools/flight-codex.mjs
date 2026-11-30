import http from 'node:http'
import { spawn, execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const port = 43127
const origins = new Set(['http://flighttracker.bestversion', 'http://127.0.0.1', 'http://localhost'])
const topics = new Map([['summary','Uçuşu özetle.'], ['altitude','İrtifa nasıl değişti?'], ['speed','Hız nasıl değişti?']])
let busy = false

function validPoint(p) {
  return p && (p.time === null || Number.isSafeInteger(p.time)) && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90
    && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180
    && [p.altitude, p.speed].every(n => n === null || Number.isFinite(n))
}
async function ask(prompt) {
  const cwd = await mkdtemp(join(tmpdir(), 'flight-codex-'))
  const args = ['exec','--ephemeral','--sandbox','read-only','--skip-git-repo-check','-']
  try {
    return await new Promise((resolve, reject) => {
      const windows = process.platform === 'win32'
      // Only this fixed command reaches cmd.exe. Flight data goes through stdin.
      const child = windows
        ? spawn('cmd.exe', ['/d','/c','codex.cmd', ...args], {cwd, windowsHide:true})
        : spawn('codex', args, {cwd})
      let answer = ''
      let log = ''
      const timer = setTimeout(() => {
        if (windows && child.pid) execFile('taskkill',['/pid',String(child.pid),'/t','/f'])
        else child.kill('SIGKILL')
      }, 90000)
      child.stdout.setEncoding('utf8').on('data', chunk => { answer += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { log = (log + chunk).slice(-3000) })
      child.stdin.on('error', () => {})
      child.on('error', error => { clearTimeout(timer); reject(error) })
      child.on('close', code => {
        clearTimeout(timer)
        if (code === 0 && answer.trim()) resolve(answer.trim())
        else reject(new Error(log || 'Codex yanıt vermedi.'))
      })
      child.stdin.end(prompt)
    })
  } finally { await rm(cwd, {recursive:true, force:true}) }
}

http.createServer(async (req,res) => {
  const send = (status, data) => {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(data))
  }
  if (req.headers.host !== '127.0.0.1:' + port || !origins.has(req.headers.origin)) return send(403,{error:'Erişim reddedildi.'})
  res.setHeader('Access-Control-Allow-Origin',req.headers.origin)
  res.setHeader('Vary','Origin')
  if (req.url !== '/flight' && req.url !== '/support') return send(404,{})
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type',
      'Access-Control-Allow-Private-Network':'true'})
    return res.end()
  }
  if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') return send(400,{error:'Geçersiz istek.'})
  let input
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 131072) return send(413,{error:'Veri çok büyük.'})
    }
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch { return send(400,{error:'Geçersiz veri.'}) }
  
  if (req.url === '/support') {
    const question = typeof input?.question === 'string' ? input.question.trim() : '';
    const history = input?.history ?? [];
    if (!question || question.length > 1200) return send(400, {error:'Geçersiz mesaj.'});
    if (!Array.isArray(history) || history.length > 3 || history.some(turn =>
      typeof turn?.question !== 'string' || turn.question.length > 1200 ||
      typeof turn?.answer !== 'string' || turn.answer.length > 1500)) {
      return send(400, {error:'Geçersiz sohbet geçmişi.'});
    }
    if (busy) return send(429, {error:'Bir yanıt hazırlanıyor. Biraz sonra tekrar dene.'});
    busy = true;
    try {
      const prompt = [
        'FlightTracker Destek Hattısın. Kullanıcıyla doğal sohbet et ve takip sorularında geçmişi kullan.',
        'Canlı Harita güncel gözlemleri, Geçmiş Kayıtlar arşivi gösterir.',
        'Uçuş Asistanı haritadan seçilen uçağın ölçümlerini yorumlar.',
        'Bu genel sohbete canlı konum veya tarife gönderilmiyor. Güncel uçuş bilgisi uydurma. Komut çalıştırma.',
        JSON.stringify({history, question})
      ].join('\n');
      return send(200, {answer: await ask(prompt)});
    } catch (error) {
      console.error(error.message);
      return send(502, {error:'Codex yanıt veremedi. Servis terminalini kontrol et.'});
    } finally { busy = false; }
  }
  const question = typeof input?.question === 'string' ? input.question.trim() : topics.get(input?.topic)
  if (!question || question.length > 1200) return send(400,{error:'Soru boş veya çok uzun.'})
  if (!['live','archive'].includes(input.mode)) return send(400,{error:'Uçuş görünümü tanınmadı.'})
  if (!Array.isArray(input.points) || !input.points.length)
    return send(400,{error:'Panel seçili uçaktan hiç ölçüm göndermedi. Haritayı yenileyip uçağı tekrar seç.'})
  if (input.points.length > 20) return send(400,{error:'Bir istekte en fazla 20 ölçüm kullanılabilir.'})
  const points = input.points.filter(validPoint)
  if (!points.length) return send(400,{error:'Gönderilen ölçümlerde geçerli koordinat veya sayısal uçuş verisi bulunamadı.'})
  if (busy) return send(429,{error:'Önceki analiz sürüyor. Biraz sonra tekrar dene.'})
  busy = true
  try {
    const rows = points.map(({time,altitude,speed,lat,lon}) => [time,altitude,speed,lat,lon])
    const history = Array.isArray(input.history)
  ? input.history
      .filter(turn =>
        typeof turn?.question === 'string' &&
        typeof turn?.answer === 'string'
      )
      .slice(-6)
      .map(turn => ({
        question: turn.question.slice(0, 1200),
        answer: turn.answer.slice(0, 2000),
      }))
  : []




const prompt = [
  'Adın Destek. FlightTracker içinde kullanıcının sorularını Türkçe ve doğal bir dille yanıtlıyorsun.',
  'Önceki soru ve cevapları konuşmanın devamını anlamak için kullan.',
  'Kullanıcı sana bir takma ad verirse kabul et. Sonra adını sorarsa bu konuşmada verdiği adı söyle.',
  'Yalnızca kullanıcı uçuş hakkında soru sorduğunda ilgili ölçümleri kullan. Eksik veriyi belirt.',
  'Gündelik bir sohbet sorusunda irtifa, hız veya konum özeti ekleme.',
  JSON.stringify({
    sohbetGecmisi: history,
    gorunum: input.mode,
    olcumler: rows,
    sonMesaj: question,
  }),
].join('\n')
    send(200,{answer:await ask(prompt)})
  } catch (error) {
    console.error(error.message)
    send(502,{error:'Codex yanıt veremedi. Ayrıntı için servis terminaline bak.'})
  } finally { busy = false }
}).listen(port,'127.0.0.1',() => console.log('FlightTracker Codex v3 hazır: 127.0.0.1:' + port))
