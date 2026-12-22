// Site statique : les offres viennent de donnees/offres.json, le reste vit dans le navigateur.
const RADII = [5, 10, 20, 30, 50, 100];
const DEFAULT_RADIUS = 30;
const PAGE_SIZE = 50;
const SOURCES = { linkedin: 'LinkedIn', indeed: 'Indeed' };

// ===== OUTILS =====
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fold = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const plural = (n, word) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;
const safeUrl = u => /^https:\/\//i.test(u) ? u : '#';

const PREFIX = 'stages:';
function load(key, fallback) {
    try { return JSON.parse(localStorage.getItem(PREFIX + key)) ?? fallback; }
    catch { return fallback; }
}
function save(key, value) {
    try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; }
    catch (err) {
        console.error(err);
        toast("Ton navigateur refuse l'enregistrement. Ce changement sera perdu à la fermeture.");
        return false;
    }
}

let offers = [];
let shown = PAGE_SIZE;
let openUrl = null;
let letterUrl = null;
let newUrls = new Set();
let zones = load('zones', []);          // [{ ville, departement, lat, lon, rayon }]
let mine = load('offres', {});          // url -> { statut: gardee|postulee|acceptee|ecartee, date, offre }
let profile = load('profil', '');
const letters = load('lettres', {});
const filters = { text: '', field: '', source: '' };
let sortOrder = load('tri', 'asc');
const statusOf = url => mine[url]?.statut;

function formatDate(value) {
    const d = new Date(value || NaN);
    return isNaN(d) ? '' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
function setStatusText(id, text, kind = '') {
    $(id).textContent = text;
    $(id).dataset.kind = kind;
}
let toastTimer;
function toast(text, undo) {
    clearTimeout(toastTimer);
    $('toast-text').textContent = text;
    $('toast-undo').hidden = !undo;
    $('toast-undo').onclick = () => { $('toast').hidden = true; undo(); };
    $('toast').hidden = false;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 8000);
}

// ===== NAVIGATION =====
function showTab(tab) {
    document.querySelectorAll('[data-tab]').forEach(b => {
        if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
        $('tab-' + b.dataset.tab).hidden = b.dataset.tab !== tab;
    });
    openUrl = letterUrl = null;
    window.scrollTo(0, 0);
    render();
}
document.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => showTab(b.dataset.tab); });

// ===== FILTRES =====
function fillSelect(id, values, allLabel, label = v => v) {
    $(id).innerHTML = `<option value="">${allLabel}</option>` +
        values.map(v => `<option value="${esc(v)}">${esc(label(v))}</option>`).join('');
}
$('filters').addEventListener('input', () => {
    filters.text = $('f-text').value;
    filters.field = $('f-field').value;
    filters.source = $('f-source').value;
    if ($('f-sort').value !== sortOrder) { sortOrder = $('f-sort').value; save('tri', sortOrder); }
    shown = PAGE_SIZE;
    renderOffers();
});
$('filters').addEventListener('submit', e => e.preventDefault());
$('filters').addEventListener('reset', () => {
    Object.assign(filters, { text: '', field: '', source: '' });
    shown = PAGE_SIZE;
    setTimeout(() => { $('f-sort').value = sortOrder; renderOffers(); $('f-text').focus(); });
});
$('f-sort').value = sortOrder;

function distanceKm(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
        + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
}
// Tri par date de publication. Les offres sans date restent à la fin dans les deux sens.
function byDate(a, b) {
    const [x, y] = [Date.parse(a.date), Date.parse(b.date)];
    if (isNaN(x) || isNaN(y)) return isNaN(x) - isNaN(y);
    return sortOrder === 'asc' ? x - y : y - x;
}
function visibleOffers() {
    const text = fold(filters.text);
    return offers.filter(o =>
        !['ecartee', 'acceptee'].includes(statusOf(o.url)) &&
        (!zones.length || zones.some(z => distanceKm(z, o) <= z.rayon)) &&
        (!filters.field || o.domaines.includes(filters.field)) &&
        (!filters.source || o.source === filters.source) &&
        (!text || fold(`${o.titre} ${o.entreprise}`).includes(text))
    ).sort(byDate);
}

// ===== AFFICHAGE =====
function flagFor(url) {
    const m = mine[url];
    if (m?.statut === 'acceptee') return '<span class="flag done">Accepté</span>';
    if (m?.statut === 'postulee') return `<span class="flag done">Postulé le ${esc(m.date)}</span>`;
    if (m?.statut === 'gardee') return '<span class="flag done">Gardée</span>';
    return newUrls.has(url) ? '<span class="flag">Nouveau</span>' : '';
}

function letterHtml(url) {
    if (letterUrl !== url) return '';
    return `<div class="letter">
        <h3>Lettre de motivation</h3>
        <p>${profile
            ? "Copie la demande et colle-la dans un assistant gratuit comme Claude ou ChatGPT, avec le texte de l'annonce. Colle ensuite sa réponse ici et relis-la."
            : "Remplis d'abord « Mon profil » pour que la lettre parle de toi."}</p>
        <button type="button" class="btn" data-action="${profile ? 'copy-prompt' : 'go-profile'}">${profile ? 'Copier la demande' : 'Remplir mon profil'}</button>
        <label for="letter-text">Ta lettre</label>
        <textarea id="letter-text" rows="14">${esc(letters[url])}</textarea>
        <div class="actions">
            <button type="button" class="btn" data-action="copy">Copier la lettre</button>
            <button type="button" class="btn" data-action="pdf">Imprimer ou enregistrer en PDF</button>
        </div></div>`;
}

function offerHtml(o, tab, i) {
    const open = openUrl === o.url;
    const id = `${tab}-${i}`;
    const status = statusOf(o.url);
    const button = (action, label) => `<button type="button" class="btn" data-action="${action}">${label}</button>`;
    let actions = `<a class="btn primary" href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener noreferrer">Voir l'annonce</a>`;
    if (status === 'postulee') actions += button('accept', "J'ai été accepté") + button('hide', "J'ai été refusé");
    else if (status !== 'acceptee') {
        actions += button('apply', "J'ai postulé");
        actions += status === 'gardee' ? button('unsave', 'Ne plus garder') : button('save', "Garder l'offre");
        actions += button('hide', "Écarter l'offre");
    }
    if (status !== 'acceptee') actions += button('letter', 'Préparer une lettre');
    return `<li class="offer ${open ? 'open' : ''}" data-url="${esc(o.url)}">
        <button type="button" class="offer-row" data-action="toggle" aria-expanded="${open}" aria-controls="${id}">
            <span class="offer-title">${esc(o.titre)}
                <span class="offer-company">${esc(o.entreprise || 'Entreprise non précisée')} ${flagFor(o.url)}</span></span>
            <span class="offer-meta place">${esc(o.lieu)}</span>
            <span class="offer-meta">${esc(SOURCES[o.source] || o.source)}</span>
            <span class="offer-meta date">${esc(formatDate(o.date))}</span>
        </button>
        <div class="offer-detail" id="${id}" ${open ? '' : 'hidden'}>${open ? `
            <p class="offer-text">${esc(o.domaines.join(', '))}</p>
            <div class="actions">${actions}</div>
            ${letterHtml(o.url)}` : ''}
        </div>
    </li>`;
}

// Redessine une liste sans perdre le focus clavier.
function draw(list, items, tab, emptyText) {
    const active = list.contains(document.activeElement) ? document.activeElement : null;
    const url = active?.closest('.offer')?.dataset.url;
    const action = active?.dataset.action;
    const index = active ? [...list.children].indexOf(active.closest('.offer')) : -1;
    list.innerHTML = items.length
        ? items.map((o, i) => offerHtml(o, tab, i)).join('')
        : `<li class="empty">${emptyText}</li>`;
    if (!active) return;
    const row = [...list.children].find(li => li.dataset.url === url) || list.children[Math.min(index, list.children.length - 1)];
    (row?.querySelector(`[data-action="${action}"]`) || row?.querySelector('.offer-row'))?.focus({ preventScroll: true });
}

function renderOffers() {
    const items = visibleOffers();
    const filtered = !!(filters.text || filters.field || filters.source);
    $('f-reset').hidden = !filtered;
    $('offer-count').textContent = offers.length ? plural(items.length, 'offre') : '';
    draw($('offer-list'), items.slice(0, shown), 'offre', !offers.length
        ? 'Aucune offre pour le moment. La liste est mise à jour chaque matin.'
        : filtered ? 'Aucune offre ne correspond à ces filtres.' : 'Aucune offre dans ces zones. Agrandis un rayon ou ajoute une ville.');
    $('more').hidden = items.length <= shown;
    drawMap(items);
}
function renderMine() {
    const items = Object.entries(mine).filter(([, m]) => m.statut !== 'ecartee').map(([url, m]) => ({ ...m.offre, url }));
    $('mine-count').textContent = items.length ? `(${items.length})` : '';
    draw($('mine-list'), items, 'mienne', 'Les offres que tu gardes et celles où tu as postulé arrivent ici.');
}
function render() { renderOffers(); renderMine(); }
$('more').onclick = () => {
    const first = shown;
    shown += PAGE_SIZE;
    renderOffers();
    $('offer-list').children[first]?.querySelector('.offer-row').focus();
};

// ===== ACTIONS SUR UNE OFFRE =====
function setStatus(url, statut) {
    const before = mine[url];
    const { url: _, vu, ...offre } = offers.find(o => o.url === url) || before?.offre || {};
    if (statut) mine[url] = { statut, date: statut === 'postulee' ? new Date().toLocaleDateString('fr-FR') : before?.date, offre };
    else delete mine[url];
    if (['ecartee', 'acceptee'].includes(statut)) openUrl = null;
    save('offres', mine);
    render();
    return () => { if (before) mine[url] = before; else delete mine[url]; save('offres', mine); render(); };
}
const hide = url => toast('Offre écartée.', setStatus(url, 'ecartee'));

function letterPrompt(o) {
    return `Écris une lettre de motivation en français pour une candidature de stage.

Mon profil :
${profile}

L'offre :
- Poste : ${o.titre}
- Entreprise : ${o.entreprise || 'non précisée'}
- Lieu : ${o.lieu}

Consignes :
- 4 ou 5 paragraphes, environ 350 mots, ton professionnel et naturel.
- Relie mes expériences aux missions de l'offre.
- N'invente aucune compétence ni expérience absente de mon profil.
- Commence par « Madame, Monsieur, » et termine par une phrase de politesse.
- Donne seulement le corps de la lettre.

Texte de l'annonce :
[colle ici le texte de l'annonce]`;
}
async function copy(text, message) {
    try { await navigator.clipboard.writeText(text); toast(message); }
    catch { toast('Copie impossible dans ce navigateur.'); }
}
function printLetter(o) {
    const title = document.title;
    $('print-sheet').textContent = letters[o.url];
    document.title = `Lettre ${o.entreprise}`.trim();  // nom proposé pour le PDF
    window.print();
    document.title = title;
}

function onOfferClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const url = btn.closest('.offer').dataset.url;
    const offer = offers.find(o => o.url === url) || { ...mine[url]?.offre, url };
    switch (btn.dataset.action) {
        case 'toggle': openUrl = openUrl === url ? null : url; letterUrl = null; render(); break;
        case 'apply': toast('Ajoutée à tes candidatures.', setStatus(url, 'postulee')); break;
        case 'save': toast('Offre gardée.', setStatus(url, 'gardee')); break;
        case 'unsave': setStatus(url, null); break;
        case 'hide': hide(url); break;
        case 'accept': setStatus(url, 'acceptee'); celebrate(); break;
        case 'letter': letterUrl = letterUrl === url ? null : url; render(); break;
        case 'go-profile': showTab('profile'); $('profile-text').focus(); break;
        case 'copy-prompt': copy(letterPrompt(offer), "Demande copiée. Ajoute le texte de l'annonce à la fin."); break;
        case 'copy': letters[url] ? copy(letters[url], 'Lettre copiée.') : toast("Colle d'abord ta lettre."); break;
        case 'pdf': letters[url] ? printLetter(offer) : toast("Colle d'abord ta lettre."); break;
    }
}
for (const id of ['offer-list', 'mine-list']) {
    $(id).addEventListener('click', onOfferClick);
    $(id).addEventListener('input', e => {
        if (e.target.id !== 'letter-text') return;
        letters[letterUrl] = e.target.value;
        save('lettres', letters);
    });
}

// Glisser vers la gauche pour écarter une offre (mobile).
let swipe = null;
$('offer-list').addEventListener('touchstart', e => {
    const row = e.target.closest('.offer-row');
    swipe = row && { row, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0 };
}, { passive: true });
$('offer-list').addEventListener('touchmove', e => {
    if (!swipe) return;
    const dx = e.touches[0].clientX - swipe.x;
    const dy = e.touches[0].clientY - swipe.y;
    if (!swipe.dx && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }
    swipe.dx = Math.min(0, dx);
    swipe.row.style.transform = `translateX(${swipe.dx}px)`;
}, { passive: true });
$('offer-list').addEventListener('touchend', () => {
    if (!swipe) return;
    swipe.row.style.transform = '';
    if (swipe.dx < -100) hide(swipe.row.closest('.offer').dataset.url);
    swipe = null;
});
$('offer-list').addEventListener('touchcancel', () => { if (swipe) swipe.row.style.transform = ''; swipe = null; });


// ===== ZONES =====
const zoneLabel = z => z.departement && z.departement !== z.ville ? `${z.ville} (${z.departement})` : z.ville;
const cityKey = v => fold(v).replace(/[^a-z0-9]+/g, ' ').trim();
const radiusOptions = selected => RADII.map(r => `<option value="${r}" ${r === selected ? 'selected' : ''}>${r} km</option>`).join('');
$('zone-radius').innerHTML = radiusOptions(DEFAULT_RADIUS);

function renderZones() {
    $('zone-list').innerHTML = zones.map((z, i) => `
        <li><span class="city">${esc(zoneLabel(z))}</span>
            <select data-i="${i}" aria-label="Rayon autour de ${esc(z.ville)}">${radiusOptions(z.rayon)}</select>
            <button type="button" data-i="${i}" aria-label="Retirer ${esc(z.ville)}">×</button></li>`).join('')
        || '<li class="none">Aucune zone choisie : toutes les offres sont affichées.</li>';
}
function setZones(next) {
    zones = next;
    shown = PAGE_SIZE;
    save('zones', zones);
    renderZones();
    renderOffers();
}
$('zone-list').addEventListener('change', e => {
    const i = Number(e.target.dataset.i);
    setZones(zones.map((z, k) => k === i ? { ...z, rayon: Number(e.target.value) } : z));
    $('zone-list').querySelector(`select[data-i="${i}"]`)?.focus();
});
$('zone-list').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    setZones(zones.filter((_, k) => k !== Number(btn.dataset.i)));
    $('zone-city').focus();
});

const knownCities = new Map();
async function findCities(name) {
    const known = knownCities.get(cityKey(name));
    if (known) return [known];
    const params = new URLSearchParams({ nom: name.replace(/\s*\(.*$/, ''), fields: 'nom,departement,centre', boost: 'population', limit: '8' });
    const res = await fetch(`https://geo.api.gouv.fr/communes?${params}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`geo.api ${res.status}`);
    const cities = (await res.json()).filter(c => c.centre).map(c => ({
        ville: c.nom, departement: c.departement?.nom || '', lat: c.centre.coordinates[1], lon: c.centre.coordinates[0]
    }));
    cities.forEach(c => knownCities.set(cityKey(zoneLabel(c)), c));
    return cities;
}
let cityTimer;
$('zone-city').addEventListener('input', () => {
    clearTimeout(cityTimer);
    const name = $('zone-city').value.trim();
    if (name.length < 2 || name.includes('(')) return;
    cityTimer = setTimeout(async () => {
        try {
            const cities = await findCities(name);
            $('city-options').innerHTML = cities.map(c => `<option value="${esc(zoneLabel(c))}"></option>`).join('');
        } catch (err) { console.error(err); }
    }, 250);
});
$('zone-form').addEventListener('submit', async e => {
    e.preventDefault();
    const typed = $('zone-city').value.trim();
    const submit = $('zone-form').querySelector('[type=submit]');
    if (submit.disabled) return;
    if (!typed) { setStatusText('zone-status', 'Indique une ville.', 'error'); $('zone-city').focus(); return; }
    submit.disabled = true;
    setStatusText('zone-status', 'Vérification de la ville…');
    try {
        const cities = await findCities(typed);
        const city = cities.find(c => [c.ville, zoneLabel(c)].some(v => cityKey(v) === cityKey(typed)));
        if (!city) {
            setStatusText('zone-status', cities.length
                ? `Ville introuvable. Tu voulais dire : ${cities.slice(0, 3).map(zoneLabel).join(', ')} ?`
                : `Aucune commune française ne s'appelle « ${typed} ».`, 'error');
        } else if (zones.some(z => zoneLabel(z) === zoneLabel(city))) {
            setStatusText('zone-status', `${zoneLabel(city)} est déjà dans la liste.`, 'error');
        } else {
            setStatusText('zone-status', '');
            $('zone-city').value = '';
            $('city-options').innerHTML = '';
            setZones([...zones, { ...city, rayon: Number($('zone-radius').value) }]);
        }
    } catch (err) {
        console.error(err);
        setStatusText('zone-status', 'Le service des communes ne répond pas. Réessaie dans un instant.', 'error');
    }
    submit.disabled = false;
    $('zone-city').focus();
});

// ===== CARTE =====
const LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
let mapReady = null;
let layer = null;
let lastItems = [];
let lastZones = null;

function loadMap() {
    const add = (tag, attrs) => new Promise((resolve, reject) => {
        document.head.append(Object.assign(document.createElement(tag), attrs, { crossOrigin: '', onload: resolve, onerror: reject }));
    });
    return Promise.all([
        add('link', { rel: 'stylesheet', href: `${LEAFLET}.css`, integrity: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=' }),
        add('script', { src: `${LEAFLET}.js`, integrity: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=' })
    ]).then(() => {
        const map = L.map('map', { scrollWheelZoom: false, dragging: !matchMedia('(pointer: coarse)').matches });
        L.tileLayer('https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&TILEMATRIXSET=PM&FORMAT=image/png&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
            { maxZoom: 18, attribution: '© IGN' }).addTo(map);
        layer = L.featureGroup().addTo(map);
        return map;
    });
}

async function drawMap(items) {
    lastItems = items;
    if (!$('map').offsetParent) return;  // carte masquée : dessinée à l'ouverture
    try {
        const map = await (mapReady ??= loadMap());
        items = lastItems;
        map.invalidateSize();
        const key = JSON.stringify(zones);
        if (key !== lastZones) {
            lastZones = key;
            const bounds = zones.length
                ? zones.map(z => L.latLng(z.lat, z.lon).toBounds(z.rayon * 2000)).reduce((all, b) => all.extend(b), L.latLngBounds([]))
                : L.latLngBounds([[42.3, -4.8], [51.1, 8.2]]);
            map.fitBounds(bounds, { padding: [20, 20], animate: false });
        }
        layer.clearLayers();
        zones.forEach(z => L.circle([z.lat, z.lon], { radius: z.rayon * 1000, color: '#0b5d4e', weight: 2, fillOpacity: .08, interactive: false }).addTo(layer));
        const places = new Map();
        items.forEach(o => {
            const id = `${o.lat},${o.lon}`;
            if (!places.has(id)) places.set(id, { ...o, names: new Set(), count: 0 });
            places.get(id).count++;
            places.get(id).names.add(o.lieu);
        });
        [...places.values()].sort((a, b) => b.count - a.count).forEach(p => {
            const label = document.createElement('span');
            label.textContent = `${p.names.size > 1 ? `${[...p.names][0]} et alentours` : p.lieu} : ${plural(p.count, 'offre')}`;
            L.circleMarker([p.lat, p.lon], { radius: Math.min(22, 4 + 2 * Math.sqrt(p.count)), color: '#fff', weight: 1.5, fillColor: '#0b5d4e', fillOpacity: .85 })
                .bindPopup(label).addTo(layer);
        });
        $('map-error').hidden = true;
    } catch (err) {
        console.error(err);
        mapReady = null;
        $('map-error').hidden = false;
    }
}
$('map-toggle').onclick = () => {
    const open = $('map-box').classList.toggle('open');
    $('map-toggle').setAttribute('aria-expanded', open);
    $('map-toggle').textContent = open ? 'Masquer la carte' : 'Voir la carte';
    if (open) { lastZones = null; drawMap(lastItems); }
};
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => drawMap(lastItems), 200); });

// ===== PROFIL =====
$('profile-text').value = profile;
$('profile-form').addEventListener('submit', e => {
    e.preventDefault();
    profile = $('profile-text').value.trim();
    if (save('profil', profile)) setStatusText('profile-status', 'Profil enregistré dans ce navigateur.', 'ok');
});
$('erase').onclick = () => {
    if (!confirm('Effacer tes zones, tes offres, ton profil et tes lettres ? Ce sera définitif.')) return;
    Object.keys(localStorage).filter(k => k.startsWith(PREFIX)).forEach(k => localStorage.removeItem(k));
    location.reload();
};

// ===== STAGE ACCEPTÉ =====
let fireworksId = null;
function celebrate() {
    $('congrats').showModal();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = $('fireworks');
    const ctx = canvas.getContext('2d');
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    const colors = ['#3fb79f', '#ffffff', '#ffb020', '#ff7a6b'];
    const particles = [];
    let bursts = 0, last = 0;
    const frame = now => {
        if (bursts < 14 && now - last > 250) {
            last = now; bursts++;
            const x = canvas.width * (.1 + Math.random() * .8);
            const y = canvas.height * (.1 + Math.random() * .5);
            for (let k = 0; k < 70; k++) {
                const angle = Math.PI * 2 / 70 * k, speed = 2 + Math.random() * 6;
                particles.push({ x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, alpha: 1, size: 2 + Math.random() * 3, color: colors[k % colors.length] });
            }
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (let i = particles.length - 1; i >= 0; i--) {
            const p = particles[i];
            p.x += p.vx; p.y += p.vy; p.vy += .07; p.alpha -= .011;
            if (p.alpha <= 0) { particles.splice(i, 1); continue; }
            ctx.globalAlpha = p.alpha;
            ctx.fillStyle = p.color;
            ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
        }
        if (bursts < 14 || particles.length) fireworksId = requestAnimationFrame(frame);
    };
    fireworksId = requestAnimationFrame(frame);
}
$('congrats-close').onclick = () => $('congrats').close();
$('congrats').addEventListener('close', () => cancelAnimationFrame(fireworksId));

// ===== DÉMARRAGE =====
renderZones();
renderMine();
try {
    const res = await fetch('donnees/offres.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`offres.json ${res.status}`);
    const data = await res.json();
    offers = data.offres;
    const known = load('vues', null);
    if (known) { const seen = new Set(known); newUrls = new Set(offers.map(o => o.url).filter(u => !seen.has(u))); }
    save('vues', offers.map(o => o.url));
    if (data.maj) $('updated').textContent = `Mis à jour le ${new Date(data.maj).toLocaleString('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}`;
    const unique = values => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'fr'));
    fillSelect('f-field', unique(offers.flatMap(o => o.domaines)), 'Tous');
    fillSelect('f-source', unique(offers.map(o => o.source)), 'Toutes', v => SOURCES[v] || v);
    render();
} catch (err) {
    console.error(err);
    $('offer-list').innerHTML = '<li class="empty">Impossible de charger les offres. Vérifie ta connexion, puis recharge la page.</li>';
}
