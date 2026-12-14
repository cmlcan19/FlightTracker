// Uygulamanın HTML iskeleti ve küçük DOM yardımcıları.

// =====================================================
// HTML
// =====================================================

const svgIcon = (path: string) =>
  `<svg class="icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`
const ICON_REFRESH = svgIcon('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>')
const ICON_CHAT = svgIcon('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>')
const ICON_CLOSE = svgIcon('<path d="M18 6 6 18M6 6l12 12"/>')
const ICON_SEARCH = svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>')


export function renderLayout(root: HTMLElement): void {
  root.innerHTML = `
  <header class="topbar">
    <h1 class="brand"><i class="radar" aria-hidden="true"></i>Flight<span>Tracker</span></h1>
    <nav class="view-tabs" aria-label="Harita görünümü">
      <button id="tab-live" class="active" type="button" aria-pressed="true">Canlı</button>
      <button id="tab-archive" type="button" aria-pressed="false">Arşiv</button>
    </nav>
    <div class="topbar-actions">
      <button id="open-map-chat" class="ghost" type="button">${ICON_CHAT}<span>Destek</span></button>
      <button id="refresh" class="icon-btn" type="button" aria-label="Yenile" title="Yenile">${ICON_REFRESH}</button>
    </div>
  </header>

  <dialog id="map-chat-dialog" class="chat-dialog" aria-labelledby="map-chat-title">
    <div class="flight-chat-header">
      <strong id="map-chat-title">Destek</strong>
      <button id="close-map-chat" class="icon-btn" type="button" aria-label="Kapat">${ICON_CLOSE}</button>
    </div>
    <div id="map-chat-messages" role="log" aria-label="Mesajlar"></div>
    <form id="map-chat-form">
      <input id="map-chat-input" aria-label="Destek mesajı" maxlength="1200"
        placeholder="Bir mesaj yaz…" autocomplete="off" required />
      <button type="submit" class="primary">Gönder</button>
    </form>
  </dialog>

  <main>
    <section class="console" aria-label="Uçuş filtreleri">
      <div class="search-bar">
        <label for="flight-search" class="visually-hidden">Uçak ara</label>
        ${ICON_SEARCH}
        <input id="flight-search" type="search" placeholder="Çağrı kodu veya ICAO24 ara" autocomplete="off" />
        <button id="clear-search" type="button" aria-label="Aramayı temizle" title="Temizle">${ICON_CLOSE}</button>
      </div>

      <div id="scope-switch" class="segmented" role="group" aria-label="Canlı harita kapsamı">
        <button id="scope-world" type="button" aria-pressed="true">Dünya</button>
        <button id="scope-istanbul" type="button" aria-pressed="false">İstanbul</button>
      </div>
      <div id="region-slot"></div>

      <div id="hub-filters" class="chips" role="group" aria-label="İstanbul havalimanı" hidden>
        <button type="button" data-hub="IST"></button><button type="button" data-hub="SAW"></button>
        <button type="button" data-hub="">İkisi</button>
      </div>
      <section id="airport-counts" hidden aria-label="Havalimanı bazında uçuşlar">
        <strong></strong>
        <table><thead><tr><th rowspan="2" scope="col">Havalimanı</th><th colspan="2">İstanbul’a</th><th colspan="2">İstanbul’dan</th></tr><tr><th scope="col">IST</th><th scope="col">SAW</th><th scope="col">IST</th><th scope="col">SAW</th></tr></thead><tbody></tbody></table>
      </section>

      <section id="archive-controls" hidden>
        <label><span>Başlangıç <small>· Türkiye saati</small></span>
          <input id="archive-from" type="datetime-local" />
        </label>
        <label><span>Bitiş <small>· Türkiye saati</small></span>
          <input id="archive-to" type="datetime-local" />
        </label>
        <button id="archive-load" class="primary" type="button">Kayıtları getir</button>
        <span class="archive-help">En fazla 7 gün · haritada en fazla 100 uçak</span>
      </section>

      <div class="status-card">
        <div id="status" role="status">Konumlar yükleniyor...</div>
        <p id="freshness"></p>
        <div id="live-status" role="status">Canlı bağlantı hazırlanıyor...</div>
        <div class="legend" aria-label="Harita renkleri"><span>Güncel</span><span>Eski / arşiv</span><span>Seçili</span></div>
      </div>
    </section>

    <div class="map-area">
      <div id="map"></div>

      <aside id="flight-panel" hidden aria-label="Seçilen uçak">
        <div class="panel-header">
          <div>
            <span class="eyebrow">Seçili uçak</span>
            <h2 id="panel-title">Uçak bilgileri</h2>
          </div>
          <button id="close-panel" class="icon-btn" type="button" aria-label="Kapat" title="Kapat">${ICON_CLOSE}</button>
        </div>
        <section class="route-card" aria-label="Uçuş rotası">
          <span class="eyebrow">Çağrı koduna kayıtlı rota</span>
          <p id="flight-route" role="status"></p>
        </section>
        <div id="panel-content"></div>
        <div class="panel-actions">
          <button id="follow-aircraft" class="primary" type="button" hidden>Canlı takip et</button>
          <button id="open-flight-chat" type="button">${ICON_CHAT}<span>Asistana sor</span></button>
        </div>
        <div id="flight-sessions" hidden></div>
        <section id="replay" hidden aria-label="Geçmiş uçuş oynatma">
          <div class="replay-row">
            <button id="replay-play" type="button">Oynat</button>
            <input id="replay-time" type="range" min="0" aria-label="Kayıtlı konum">
          </div>
          <output id="replay-reading"></output>
        </section>
      </aside>

      <footer id="details" role="status">Bilgilerini ve geçmişini görmek için bir uçağa tıkla.</footer>
    </div>
  </main>

  <dialog id="flight-chat-dialog" class="chat-dialog" aria-labelledby="flight-chat-title">
    <div class="flight-chat-header">
      <strong id="flight-chat-title">Uçuş Asistanı</strong>
      <button id="close-flight-chat" class="icon-btn" type="button" aria-label="Sohbeti kapat">${ICON_CLOSE}</button>
    </div>
    <section aria-label="Uçuş Asistanı">
      <div id="flight-chat-history"></div>
      <label for="assistant-question" class="visually-hidden">Uçuş hakkında sorun</label>
      <textarea id="assistant-question" rows="3" maxlength="1200"
        placeholder="Örneğin: Son iki ölçüm arasında ne değişti?"></textarea>
      <button id="assistant-ask" class="primary" type="button">Gönder</button>
      <p id="assistant-answer" role="status"></p>
    </section>
  </dialog>
`
}

export const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector)

  if (!element) {
    throw new Error(`HTML elemanı bulunamadı: ${selector}`)
  }

  return element
}
