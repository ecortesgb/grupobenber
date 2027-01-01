/* Portal de Comisiones — Grupo Benber.
   Lee las tablas com_* de Supabase (las sube publicar_comisiones.py). Quién ve qué lo decide la base (RLS):
   admin y dirección ven todo, gerente y supervisor su estructura, nómina lo que se paga. */
'use strict';
const CFG = window.RH_CONFIG;
const $ = s => document.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dinero = v => '$' + Number(v || 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const entero = v => Number(v || 0).toLocaleString('es-MX');
const pct = v => v == null ? '' : (Number(v) * 100).toFixed(1) + '%';
const fecha = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const ROLES = { admin: 'Administrador', direccion: 'Dirección', gerente: 'Gerente', supervisor: 'Supervisor', nomina: 'Nómina' };
const CUOTAS = { benber: 'Benber (motor)', original: 'Telefónica original', final: 'Proforma (histórico)' };
const ESTADOS_SEM = { previo: ['Previo', 'b-am'], final: ['Final', 'b-az'], pagada: ['Pagada', 'b-ok'] };
const ESTADOS_ACL = ['Pendiente', 'Enviada', 'Resuelta', 'Rechazada'];
const CLASE_ACL = { Pendiente: 'b-am', Enviada: 'b-az', Resuelta: 'b-ok', Rechazada: 'b-no' };
const MESES = { 1: 'Ene', 2: 'Feb', 3: 'Mar', 4: 'Abr', 5: 'May', 6: 'Jun', 7: 'Jul', 8: 'Ago', 9: 'Sep', 10: 'Oct', 11: 'Nov', 12: 'Dic' };
// proforma = mes corrido desde 2026: 12 = Dic (2026), 13 = Ene 27 (igual que txt_mes de barrido_pospago.py)
const mesTxt = m => MESES[(m - 1) % 12 + 1] + (m > 12 ? ' ' + (26 + Math.floor((m - 1) / 12)) : '');
const mesesTxt = c => (c.proformas || []).map(mesTxt).join(', ');
const GRUPO_CLASE = { 'Pagada': 'b-ok', 'Pagable en $0': 'b-am', 'No pagada': 'b-no', 'No impactada': 'b-az', 'Otra semana': 'b-gr', 'Sin actividad': 'b-gr' };

let sb, YO = null, SEMANAS = [], SEM = null, DATOS = {}, SEC = 'prom', CORTES = [], CORTE = null, POS = null, VISTA = null;   // VISTA = cuota que se está viendo

function setEstado(t, err) { const e = $('#estado'); e.textContent = t || ''; e.className = 'estado' + (err ? ' err' : ''); }
const ver = id => ['login', 'sinAcceso', 'portal'].forEach(x => $('#' + x).classList.toggle('oculto', x !== id));
const es = (...r) => YO && r.includes(YO.rol);

/* ---------- datos ---------- */
const POR_ID = new Set(['com_lineas', 'com_promotores', 'com_tiendas', 'com_operativos']);   // índice (semana, cuota, id), supabase_com_v13.sql
async function todo(tabla, select, filtros = {}) {
  const out = [];
  if (POR_ID.has(tabla) && 'cuota' in filtros) {   // cuenta y baja las páginas en paralelo (6 a la vez), ordenadas por id
    const base = (sel, opt) => { let q = sb.from(tabla).select(sel, opt); for (const [k, v] of Object.entries(filtros)) q = q.eq(k, v); return q; };
    const { count, error: e0 } = await base('id', { count: 'exact', head: true });
    if (e0) throw new Error(e0.message);
    const paginas = Math.ceil((count || 0) / 1000), res = new Array(paginas);
    let sig = 0;
    const trabajador = async () => {
      while (sig < paginas) {
        const n = sig++;
        for (let intento = 0; ; intento++) {
          const { data, error } = await base(select).order('id').range(n * 1000, n * 1000 + 999);
          if (!error) { res[n] = data; break; }
          if (intento >= 2) throw new Error(error.message);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, paginas) }, trabajador));
    for (const d of res) out.push(...d);
    return out;
  }
  for (let i = 0; ; i += 1000) {
    let q = sb.from(tabla).select(select).range(i, i + 999);
    for (const [k, v] of Object.entries(filtros)) q = q.eq(k, v);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}
const cuotasSem = () => Object.keys((SEM.totales || {}).cuotas || { [SEM.cuota]: 1 });
async function cargar(clave, cuota = VISTA, silencio = false) {   // cada conjunto se baja una sola vez por semana y cuota
  const k = clave === 'aclaraciones' ? clave : clave + '|' + cuota;
  if (DATOS[k]) return DATOS[k];
  const s = clave === 'aclaraciones' ? { semana: SEM.semana } : { semana: SEM.semana, cuota };
  if (!silencio) setEstado('Cargando ' + clave + '...');
  DATOS[k] = todo('com_' + clave, '*', s).then(r => { if (!silencio) setEstado(''); return r; }).catch(e => { delete DATOS[k]; throw e; });   // promesa: no se baja dos veces
  return DATOS[k];
}
const pagaCon = (sec = SEC) => sec === 'oper' ? (SEM.cuota_oper || SEM.cuota) : SEM.cuota;   // cuota de pago de cada sección
const avisoVista = () => VISTA !== pagaCon() ? ` <b class="ambar">Estás viendo la cuota ${esc(CUOTAS[VISTA])}; ${SEC === 'oper' ? 'operativos se pagan' : 'promotores se pagan'} con ${esc(CUOTAS[pagaCon()])}.</b>` : '';

/* ---------- tabla genérica: búsqueda, filtros, orden, páginas, Excel ---------- */
function tabla({ cols, filas, filtros = [], nota = '', exportar = null, extra = '', alPintar = null, estilo = null, total = null }) {
  const st = { page: 0, col: null, dir: 1, q: '', f: {} };
  const p = document.createElement('div');
  const opts = k => [...new Set(filas.map(f => f[k]).filter(v => v != null && v !== ''))].sort((a, b) => String(a).localeCompare(String(b), 'es'));
  p.innerHTML = `<div class="toolbar"><input type="search" placeholder="Buscar...">
      ${filtros.map(k => `<select data-f="${k}"><option value="">${esc(cols.find(c => c.k === k)?.t || k)}: todos</option>${opts(k).map(v => `<option>${esc(v)}</option>`).join('')}</select>`).join('')}
      ${extra}${exportar ? '<button class="xls">Descargar Excel</button>' : ''}<span class="info"></span>${total ? '<span class="pagar"></span>' : ''}</div>
    ${nota ? `<p class="note">${nota}</p>` : ''}
    <div class="tablewrap"><table><thead><tr>${cols.map((c, i) => `<th data-i="${i}">${esc(c.t)}<span></span></th>`).join('')}</tr></thead><tbody></tbody></table></div>
    <div class="pager"><button class="prev">&larr;</button><span class="pg"></span><button class="next">&rarr;</button></div>`;
  const tb = p.querySelector('tbody');
  const lista = () => {
    let r = filas;
    for (const [k, v] of Object.entries(st.f)) if (v) r = r.filter(f => String(f[k]) === v);
    if (st.q) r = r.filter(f => cols.some(c => f[c.k] != null && String(f[c.k]).toLowerCase().includes(st.q)));
    if (st.col != null) { const k = cols[st.col].k, d = st.dir; r = r.slice().sort((a, b) => { const x = a[k] ?? '', y = b[k] ?? ''; return (typeof x === 'number' && typeof y === 'number') ? (x - y) * d : String(x).localeCompare(String(y), 'es') * d; }); }
    return r;
  };
  const celda = (c, f) => {
    const v = f[c.k];
    if (c.html) return c.html(f);
    if (v == null || v === '') return '';
    if (c.tipo === '$') return dinero(v);
    if (c.tipo === '%') return pct(v);
    if (c.tipo === 'n') return entero(v);
    if (c.tipo === 'f') return fecha(v);
    return esc(v);
  };
  function draw() {
    const r = lista(), np = Math.max(1, Math.ceil(r.length / 50)); if (st.page >= np) st.page = np - 1;
    tb.innerHTML = r.slice(st.page * 50, st.page * 50 + 50).map(f => `<tr>${cols.map(c => `<td class="${['$', '%', 'n'].includes(c.tipo) ? 'num' : ''}" title="${c.tipo ? '' : esc(f[c.k])}">${celda(c, f)}</td>`).join('')}</tr>`).join('');
    p.querySelector('.info').textContent = entero(r.length) + ' filas';
    if (total) {
      const suma = k => r.reduce((a, f) => a + (Number(f[k]) || 0), 0), s1 = suma(total.k), s0 = total.pub ? suma(total.pub) : s1;
      const filtrado = st.q || Object.values(st.f).some(Boolean);
      const et = total.t || 'Total a pagar';
      p.querySelector('.pagar').innerHTML = `${et}${filtrado ? ' (filtro)' : ''}: <b>${dinero(s1)}</b>${Math.abs(s1 - s0) > 0.005 ? ` <span class="ambar">· publicado ${dinero(s0)} · ${total.dif || 'apoyos por aplicar'} ${s1 >= s0 ? '+' : ''}${dinero(s1 - s0)}</span>` : ''}`;
    }
    p.querySelector('.pg').textContent = `Página ${st.page + 1} de ${np}`;
    p.querySelector('.prev').disabled = st.page <= 0; p.querySelector('.next').disabled = st.page >= np - 1;
    p.querySelectorAll('th span').forEach((s, i) => s.textContent = st.col === i ? (st.dir === 1 ? ' ▲' : ' ▼') : '');
    if (alPintar) alPintar(tb, r.slice(st.page * 50, st.page * 50 + 50));
    if (estilo) estilarTabla(p.querySelector('table'), { fijas: estilo.fijas || 0, grupos: cols.map(c => (estilo.grupoDe ? estilo.grupoDe(c.k) : '') || '') });
  }
  p.querySelector('input[type=search]').oninput = e => { st.q = e.target.value.toLowerCase(); st.page = 0; draw(); };
  p.querySelectorAll('select[data-f]').forEach(s => s.onchange = () => { st.f[s.dataset.f] = s.value; st.page = 0; draw(); });
  p.querySelectorAll('th').forEach(th => th.onclick = () => { const i = +th.dataset.i; if (st.col === i) st.dir *= -1; else { st.col = i; st.dir = 1; } draw(); });
  p.querySelector('.prev').onclick = () => { st.page--; draw(); };
  p.querySelector('.next').onclick = () => { st.page++; draw(); };
  if (exportar) p.querySelector('.xls').onclick = () => excel(exportar, cols.filter(c => !c.soloPantalla), lista());
  p.filtradas = lista; p.redibujar = draw;
  draw(); return p;
}
/* Tablas de desglose: columnas fijas a la izquierda (hasta el nombre), encabezado fijo y color por producto.
   grupos[i] = 'tot' | 'temm' | 'porta' | 'pos' | 'com' | '' para cada columna del cuerpo. */
function estilarTabla(table, { fijas = 0, grupos = [] } = {}) {
  if (!table) return;
  table.classList.add('desg');
  const G = ['g-tot', 'g-temm', 'g-porta', 'g-pos', 'g-com', 'g-ini', 'fija', 'fija-ult'];
  const marcar = (cel, i) => {
    cel.classList.remove(...G);
    const g = grupos[i] || '', prev = i > 0 ? (grupos[i - 1] || '') : '';
    if (g) cel.classList.add('g-' + g);
    if (i > 0 && g !== prev) cel.classList.add('g-ini');
  };
  const filasH = [...table.tHead.rows], ocup = [];
  filasH.forEach((tr, r) => {
    let c = 0;
    [...tr.cells].forEach(th => {
      while (ocup[r] && ocup[r][c]) c++;
      for (let dr = 0; dr < th.rowSpan; dr++) for (let dc = 0; dc < th.colSpan; dc++) (ocup[r + dr] = ocup[r + dr] || [])[c + dc] = true;
      th._col = c; th._ult = c + th.colSpan - 1; c += th.colSpan;
      marcar(th, th._col);
    });
  });
  const cuerpo = [...table.tBodies[0].rows];
  cuerpo.forEach(tr => [...tr.cells].forEach((td, i) => marcar(td, i)));
  let intentos = 0;
  const fijar = () => {
    if (!table.isConnected || !table.offsetWidth) { if (intentos++ < 60) requestAnimationFrame(fijar); return; }
    if (filasH.length > 1) { const h = filasH[0].offsetHeight; filasH.slice(1).forEach(tr => [...tr.cells].forEach(th => { th.style.top = h + 'px'; })); }
    const ref = cuerpo[0];
    if (!fijas || !ref) return;
    const base = ref.cells[0].offsetLeft, izq = [...ref.cells].slice(0, fijas).map(c => c.offsetLeft - base);
    const poner = (cel, i) => { cel.classList.add('fija'); if (i === fijas - 1) cel.classList.add('fija-ult'); cel.style.left = izq[i] + 'px'; };
    filasH.forEach(tr => [...tr.cells].forEach(th => { if (th._ult < fijas) poner(th, th._ult); }));
    cuerpo.forEach(tr => [...tr.cells].slice(0, fijas).forEach((td, i) => poner(td, i)));
  };
  requestAnimationFrame(fijar);
}
function excel(nombre, cols, filas) {
  const ws = XLSX.utils.aoa_to_sheet([cols.map(c => c.t), ...filas.map(f => cols.map(c => { const v = f[c.k]; return c.tipo === 'f' ? fecha(v) : (v ?? ''); }))]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Datos');
  XLSX.writeFile(wb, `${nombre} - ${SEC === 'pos' && CORTE ? (CORTE.semana_pago || CORTE.corte) : SEM.semana}.xlsx`);
}

/* ---------- pestañas ---------- */
const TODOS = ['admin', 'direccion', 'gerente', 'supervisor', 'nomina'], REVISAN = ['admin', 'direccion', 'gerente', 'supervisor'];
const PESTANAS = [
  { id: 'resumen', sec: 'prom', t: 'Resumen', roles: TODOS, fn: pResumen },
  { id: 'alcP', sec: 'prom', t: 'Alcance tiendas', roles: ['admin', 'direccion', 'gerente', 'supervisor'], fn: pAlcances },
  { id: 'apP', sec: 'prom', t: 'Apoyos', roles: ['admin', 'direccion'], fn: () => pApoyos('prom') },
  { id: 'dnP', sec: 'prom', t: 'Desglose DN', roles: REVISAN, fn: pDesgloseDN },
  { id: 'resProm', sec: 'prom', t: 'Resumen promotor', roles: TODOS, fn: pResumenProm },
  { id: 'layoutP', sec: 'prom', t: 'Layout', roles: TODOS, fn: pLayoutProm },
  { id: 'lineas', sec: 'dif', t: 'Líneas (DN)', roles: REVISAN, fn: pLineas },
  { id: 'diferencias', sec: 'dif', t: 'Diferencias de líneas', roles: REVISAN, fn: pDiferencias },
  { id: 'compara', sec: 'dif', t: 'Comparativo de cuotas', roles: ['admin', 'direccion', 'gerente', 'supervisor'], fn: pCompara },
  { id: 'tiendas', sec: 'dif', t: 'Tiendas y cuota', roles: REVISAN, fn: pTiendas },
  { id: 'proforma', sec: 'dif', t: 'Cuota proforma vs Telefónica', roles: REVISAN, fn: pProforma },
  { id: 'aclaraciones', sec: 'dif', t: 'Aclaraciones', roles: REVISAN, fn: pAclaraciones },
  { id: 'nomina', sec: 'dif', t: 'Nómina', roles: ['admin', 'direccion', 'nomina'], fn: pNomina },
  { id: 'resO', sec: 'oper', t: 'Resumen', roles: TODOS, fn: pResumenOper },
  { id: 'operativos', sec: 'oper', t: 'Desglose', roles: TODOS, fn: pOperativos },
  { id: 'apO', sec: 'oper', t: 'Apoyos', roles: ['admin', 'direccion'], fn: pRevisarOper },
  { id: 'layoutO', sec: 'oper', t: 'Layout', roles: TODOS, fn: pLayoutOper },
  { id: 'posRes', sec: 'pos', t: 'Resumen', roles: TODOS, fn: pPosResumen },
  { id: 'posD', sec: 'pos', t: 'Desglose promotores', roles: TODOS, fn: pPosDesglose },
  { id: 'posR', sec: 'pos', t: 'Resumen por DN', roles: TODOS, fn: () => pPosDesglose(true) },
  { id: 'posPP', sec: 'pos', t: 'Pendiente pago proforma', roles: TODOS, fn: pPosPendiente },
  { id: 'posP', sec: 'pos', t: 'Por DN (promotor)', roles: TODOS, fn: () => pPosNivel('promotor') },
  { id: 'posS', sec: 'pos', t: 'Supervisor', roles: TODOS, fn: () => pPosNivel('supervisor') },
  { id: 'posG', sec: 'pos', t: 'Gerente', roles: TODOS, fn: () => pPosNivel('gerente') },
  { id: 'posT', sec: 'pos', t: 'Temm pospago', roles: TODOS, fn: pPosTemm },
  { id: 'posL', sec: 'pos', t: 'Layout de pago', roles: TODOS, fn: pPosLayout },
];
let activa = 'resumen';
function pintarTabs() {
  const tabs = $('#tabs'); tabs.innerHTML = '';
  PESTANAS.filter(p => p.sec === SEC && es(...p.roles)).forEach(p => {
    const b = document.createElement('button'); const n = p.id === 'apO' ? PEND_AP.oper : p.id === 'apP' ? PEND_AP.prom : 0; b.innerHTML = esc(p.t) + (n ? ` <span class="badge b-am">${entero(n)}</span>` : ''); b.classList.toggle('active', p.id === activa);
    b.onclick = () => abrirTab(p.id); tabs.appendChild(b);
  });
}
async function abrirTab(id) {
  activa = id; pintarTabs();
  const cont = $('#panels'); cont.innerHTML = '<div class="panel vacio">Cargando...</div>';
  $('#cards').innerHTML = ''; $('#cards').classList.toggle('fijas', id === 'apO');
  if (SEC !== 'pos' && !SEM) { cont.innerHTML = '<div class="panel vacio">Todavía no hay semanas publicadas.</div>'; return; }
  if (SEC === 'pos' && !CORTE) { cont.innerHTML = '<div class="panel vacio">Todavía no hay pagos de pospago publicados.</div>'; return; }
  try { const el = await PESTANAS.find(p => p.id === id).fn(); cont.innerHTML = ''; el.classList.add('panel'); cont.appendChild(el); }
  catch (e) { cont.innerHTML = `<div class="panel vacio mal">${esc(e.message)}</div>`; setEstado(''); }
}

/* ---------- aplicar / quitar apoyos SIN recalcular en el PC ----------
   El portal recalcula con las mismas reglas del motor (validado contra S46: comisión por DN, suma por promotor y operativos)
   solo las tiendas y puestos que cambian, en las dos cuotas, y actualiza lo publicado. Destino = valor SIN apoyo + apoyo aprobado. */
const numA = v => Number(v || 0);
const fechaAplicado = (amb = 'prom') => new Date(Math.max(Date.parse(SEM.publicado_en || 0) || 0, Date.parse((SEM.totales || {})['aplicado_en_' + amb] || 0) || 0));
const sinApoyos = (amb = 'prom') => !!((SEM.totales || {})['sin_apoyos_' + amb] ?? (SEM.totales || {}).sin_apoyos);
async function guardarLotes(tabla, filas) {
  for (let i = 0; i < filas.length; i += 400) {
    const { error } = await sb.from(tabla).upsert(filas.slice(i, i + 400), { onConflict: 'id' });
    if (error) throw new Error(`${tabla}: ${error.message}${/row-level security|permission/i.test(error.message) ? ' (falta aplicar supabase_com_v12.sql)' : ''}`);
  }
}
async function totalesFrescos() {   // antes de guardar totales: leer los de la base (otra pestaña o el PC pudieron cambiarlos)
  const { data, error } = await sb.from('com_semanas').select('cuota,cuota_oper,estado,totales,publicado_en').eq('semana', SEM.semana).single();
  if (error) throw new Error(error.message);
  const firma = x => { const t = x.totales || {}; return [x.publicado_en, t.aplicado_en_prom, t.aplicado_en_oper, x.cuota_oper, Object.keys(PROD_OPER).map(p => (t.cuota_oper_prod || {})[p]), !!t.oper_sin_nr].join('|'); };
  if (firma(SEM) !== firma(data)) DATOS = {};      // el PC u otra persona cambió lo publicado: lo que está en memoria ya no sirve para guardar encima
  Object.assign(SEM, data);
  return SEM.totales || {};
}
async function aplicarApoyosRapido(con, amb = 'prom', directo = false) {   // directo: lo llama la lista de Apoyos, que ya confirmó
  const P_ = amb === 'prom', O_ = amb === 'oper', que = O_ ? 'de operativos' : 'de tienda';
  await totalesFrescos();
  if (semCerrada()) throw new Error(`${SEM.semana} está en estado ${SEM.estado}: regrésala a previo para mover apoyos.`);
  const t0 = Date.now(), esq = (SEM.totales || {}).esquema;
  if (!esq) throw new Error('Esta semana no tiene el esquema de comisiones publicado; hay que republicarla una vez desde el PC.');
  if (!directo && !confirm(con ? `¿Aplicar al pago de ${SEM.semana} los apoyos ${que} aprobados?` : `¿Quitar del pago de ${SEM.semana} los apoyos ${que}? Las aprobaciones se quedan para volver a aplicarlas.`)) return;
  setEstado(con ? 'Aplicando apoyos aprobados...' : 'Quitando apoyos...');
  if (P_) await cargarApoyosTienda();
  const ajOp = O_ ? await todo('com_ajustes_oper', '*', { semana: SEM.semana }) : [];
  const apT = new Map([...AJ_TIENDA].filter(([, a]) => con && a.aprobado));
  const apO = new Map(ajOp.filter(a => con && a.aprobado).map(a => [a.nivel + '|' + a.nombre, a]));
  const tot = JSON.parse(JSON.stringify(SEM.totales || {}));
  tot.cuotas = tot.cuotas || {};
  const sinApoyoOper = {}, cuenta = { tiendas: 0, ventas: 0, promotores: 0, operativos: 0 };
  for (const m of ['original', 'benber']) {
    setEstado(`${con ? 'Aplicando' : 'Quitando'} apoyos: cuota ${CUOTAS[m]}...`);
    const li = P_ ? await cargar('lineas', m) : [], pr = P_ ? await cargar('promotores', m) : [], ti = P_ ? await cargar('tiendas', m) : [], op = O_ ? await cargar('operativos', m) : [];
    // 1) tiendas: alcance destino
    const dest = new Map(), tiUpd = [];
    for (const t of ti) {
      const d = t.datos || {}, a = apT.get(String(t.idpdv));
      const real = { nat: numA(d.TotalNatReal ?? d.TotalNat), cuota: numA(d.TotalCuotaReal ?? d.TotalCuota), natTemm: numA(d.TemmNatReal ?? d.TemmNat), cuotaTemm: numA(d.TemmCuotaReal ?? d.TemmCuota) };
      const v = (k, y) => (a && a[k] != null ? Number(a[k]) : y);
      const x = { nat: v('altas_nat', real.nat), cuota: v('cuota_total', real.cuota), natTemm: v('temm_nat', real.natTemm), cuotaTemm: v('cuota_temm', real.cuotaTemm) };
      const nota = a ? [a.nota, a.usuario].filter(Boolean).join(' · ') : '';
      if (x.nat === numA(d.TotalNat) && x.cuota === numA(d.TotalCuota) && x.natTemm === numA(d.TemmNat) && x.cuotaTemm === numA(d.TemmCuota) && (d.AjusteManual || '') === nota) continue;
      dest.set(t.idpdv, { x, nota });
      t.datos = Object.assign({}, d, { TotalNat: x.nat, TotalCuota: x.cuota, TemmNat: x.natTemm, TemmCuota: x.cuotaTemm,
        TotalAlcance: x.cuota ? x.nat / x.cuota : null, TemmAlcance: x.cuotaTemm ? x.natTemm / x.cuotaTemm : null, AjusteManual: nota });
      tiUpd.push(t);
    }
    // 2) ventas de esas tiendas
    const linUpd = [];
    for (const l of li) {
      const t = dest.get(l.idpdv); if (!t) continue;
      const c = comisionDN(l, t.x, esq);
      l.datos = Object.assign({}, l.datos || {}, { 'Altas Naturales': t.x.nat, 'Cuota Total': t.x.cuota, 'Alcance Total': c.aTot, 'Temm Naturales': t.x.natTemm, 'Cuota Temm': t.x.cuotaTemm, 'Alcance Temm': c.aTemm });
      Object.assign(l, { comision_temm: c.temm, comision_prepago: c.prepago, comision: c.total, ajuste: t.nota || null });
      linUpd.push(l);
    }
    // 3) promotores de esas tiendas: suma de sus ventas (idpdv + usuario; sin usuario = NO REGISTRO)
    const suma = new Map();
    for (const l of li) if (dest.has(l.idpdv)) {
      const k = l.idpdv + '|' + (l.usuario_fw || 'NO REGISTRO'), s = suma.get(k) || { t: 0, p: 0 };
      s.t += numA(l.comision_temm); s.p += numA(l.comision_prepago); suma.set(k, s);
    }
    const prUpd = [];
    for (const p of pr) {
      const t = dest.get(p.idpdv); if (!t) continue;
      const s = suma.get(p.idpdv + '|' + (p.usuario_fw || 'NO REGISTRO')) || { t: 0, p: 0 };
      Object.assign(p, { cuota_total: t.x.cuota, cuota_temm: t.x.cuotaTemm, alcance_total: t.x.cuota ? t.x.nat / t.x.cuota : 0, alcance_temm: t.x.cuotaTemm ? t.x.natTemm / t.x.cuotaTemm : 0,
        comision_temm: s.t, comision_prepago: s.p, comision: s.t + s.p });
      p.datos = Object.assign({}, p.datos || {}, { 'Altas Natural PDV': t.x.nat, 'Temm Natural PDV': t.x.natTemm });
      prUpd.push(p);
    }
    // 4) operativos: cuota destino = cuota sin apoyo ("<col> Real") + apoyo aprobado de ese puesto
    const opUpd = [], opTot = { supervisor: 0, gerente: 0, subdirector: 0 }, opSin = { supervisor: 0, gerente: 0, subdirector: 0 };
    const COLS_CU = { c_tot: 'Cuota Total Sem', c_temm: 'Cuota Temm Sem', c_porta: 'Cuota Porta Sem', c_pos: 'Cuota Pospago Sem' };
    const IDXM = O_ ? { original: idxOper(await cargar('operativos', 'original')), benber: idxOper(await cargar('operativos', 'benber')) } : null;
    const prodM = O_ && m === pagaCon('oper') ? mezclaOper() : null;
    for (const o of op) {
      if (o.nivel === 'piso') continue;
      const d = o.datos || {}, a = apO.get(o.nivel + '|' + o.nombre);
      const { cm, real, cu, pg, sin, x } = operCon(o, m, prodM, IDXM, a);   // cuota sin apoyo según la cuota de pago por producto
      opSin[o.nivel] += sin;
      opTot[o.nivel] += x.final;
      if ((d['Sin NR'] === true) === sinNR() && Object.entries(COLS_CU).every(([k, col]) => cu[k] === numA(d[col])) && ['Total', 'Temm', 'Porta'].every(p => d[`Cuota ${p} Sin Apoyo`] != null && numA(d[`Cuota ${p} Sin Apoyo`]) === real[CU_PROD[{ Total: 'tot', Temm: 'temm', Porta: 'porta' }[p]]])
        && (d['Apoyo Paga'] ?? null) === pg && x.final === numA(o.comision)) continue;
      const reales = Object.fromEntries(Object.entries(COLS_CU).filter(([, col]) => d[col + ' Real'] == null).map(([k, col]) => [col + ' Real', real[k]]));   // guarda la cuota sin apoyo la primera vez
      o.datos = Object.assign({}, d, reales, Object.fromEntries(Object.entries(PROD_OPER).map(([p, col]) => [col.replace(' Sem', ' Fuente'), cm.fuente[p]])), { 'Sin NR': sinNR(), 'Cuota Total Sin Apoyo': real.c_tot, 'Cuota Temm Sin Apoyo': real.c_temm, 'Cuota Porta Sin Apoyo': real.c_porta, 'Apoyo Paga': pg,
        '% Alcance Total Pago': x.a_tot_pago, '% Alcance Temm Pago': x.a_temm_pago, '% Alcance Porta Pago': x.a_porta_pago, 'Cuota Total Sem': x.c_tot, 'Cuota Temm Sem': x.c_temm, 'Cuota Porta Sem': x.c_porta, 'Cuota Pospago Sem': x.c_pos,
        '% Alcance Total': x.a_tot, '% Alcance Temm': x.a_temm, '% Alcance Porta': x.a_porta, '% Alcance Pospago': x.a_pos,
        'Gap Total': x.gap_tot, 'Gap Temm': x.gap_temm, 'Gap Porta': x.gap_porta, 'Gap Pospago': x.gap_pos,
        'Candado Comision': x.candado, 'Comision General': x.gen, 'Comision Temm': x.tem, 'Comision Porta': x.por, 'Comision Final': x.final });
      o.comision = x.final; opUpd.push(o);
    }
    setEstado(`Guardando cuota ${CUOTAS[m]}: ${entero(linUpd.length)} ventas, ${entero(opUpd.length)} operativos...`);
    await guardarLotes('com_tiendas', tiUpd); await guardarLotes('com_lineas', linUpd);
    await guardarLotes('com_promotores', prUpd); await guardarLotes('com_operativos', opUpd);
    tot.cuotas[m] = Object.assign({}, tot.cuotas[m] || {}, P_ ? { comision_promotores: li.reduce((a, l) => a + numA(l.comision), 0) } : { operativos: opTot });
    sinApoyoOper[m] = opSin;
    cuenta.tiendas += tiUpd.length; cuenta.ventas += linUpd.length; cuenta.promotores += prUpd.length; cuenta.operativos += opUpd.length;
  }
  const ahora = new Date().toISOString();
  if (P_) Object.assign(tot, { comision_promotores: tot.cuotas[pagaCon('prom')].comision_promotores,
    por_cuota: { original: tot.cuotas.original.comision_promotores, benber: tot.cuotas.benber.comision_promotores }, sin_apoyos_prom: !con, aplicado_en_prom: ahora });
  if (O_) Object.assign(tot, { operativos: tot.cuotas[pagaCon('oper')].operativos, operativos_sin_apoyo: sinApoyoOper[pagaCon('oper')], sin_apoyos_oper: !con, aplicado_en_oper: ahora });
  const { error } = await sb.from('com_semanas').update({ totales: tot }).eq('semana', SEM.semana);
  if (error) throw new Error(error.message);
  SEM.totales = tot;
  setEstado(`${con ? 'Apoyos aplicados' : 'Apoyos quitados'} (${que}) en ${Math.round((Date.now() - t0) / 1000)} s: ${entero(cuenta.tiendas)} tiendas, ${entero(cuenta.ventas)} ventas, ${entero(cuenta.promotores)} filas de promotor y ${entero(cuenta.operativos)} operativos (sumando las dos cuotas).`);
  if (!directo) abrirTab(activa);
}
/* bajar las dos cuotas en segundo plano para que cambiar de cuota sea inmediato */
function precargarCuotas() {
  if (!SEM || !SEM.totales || !SEM.totales.cuotas) return;
  const otra = cuotasSem().filter(m => m !== VISTA);
  (async () => { try { for (const m of [VISTA, ...otra]) for (const k of ['promotores', 'tiendas', 'operativos']) await cargar(k, m, true); } catch (e) { } })();   // las ventas (20 MB por cuota) se bajan solo al abrir Desglose DN o Alcance tiendas
}

/* ---------- promotores: resumen, alcance tiendas, desglose DN, resumen promotor ---------- */
/* Comisión por DN igual que promotores.desglose_pdv (rangos, parámetros y esquema publicado en totales.esquema).
   Validado 2026-11-30: 15,613 líneas de S46 iguales al motor en las dos cuotas. */
const PAGA_DN = new Set(['Natural', 'Registro destiempo', 'Registro sem anterior', 'Registro sem posterior']);
const rangoRecarga = m => (m == null || m === '' || isNaN(Number(m)) ? 'None' : Number(m) < 100 ? '50+' : Number(m) < 150 ? '100+' : Number(m) < 200 ? '150+' : '200+');
const rangoAlcTotal = a => (a < 0.85 ? '85-' : a < 0.95 ? '85+' : a < 1 ? '95+' : '100+');
const rangoAlcTemm = a => (a < 0.9 ? '90-' : a < 1 ? '90+' : '100+');
function comisionDN(l, alc, esq) {
  const aTot = alc.cuota ? alc.nat / alc.cuota : 0, aTemm = alc.cuotaTemm ? alc.natTemm / alc.cuotaTemm : 0;
  const rr = rangoRecarga(l.monto), prod = l.producto;
  const canal = l.cadena === 'Elektra' ? 'Elektra' : 'Coppel/Suburbia';
  const pTot = `${canal}/${['Porta', 'Porta-temm', 'Porta-Temm'].includes(prod) ? 'Porta' : 'Prepago'}/${rr}/${rangoAlcTotal(aTot)}`;
  const pTemm = ['Temm', 'Porta-temm', 'Porta-Temm'].includes(prod) ? `Temm/${rr === '200+' ? '150+' : rr}/${rangoAlcTemm(aTemm)}` : 'No Aplica';
  if (!PAGA_DN.has(l.estatus)) return { prepago: 0, temm: 0, total: 0, aTot, aTemm };
  const prepago = esq.rec[pTot] || 0, temm = (esq.temm[pTemm] || 0) * (Number(l.pvp) || 0);
  return { prepago, temm, total: prepago + temm, aTot, aTemm };
}
const alcDeLinea = d => ({ nat: Number(d['Altas Naturales'] || 0), cuota: Number(d['Cuota Total'] || 0), natTemm: Number(d['Temm Naturales'] || 0), cuotaTemm: Number(d['Cuota Temm'] || 0) });
const estatusCobro = (aTot, aTemm) => (aTot >= 0.85 && aTemm >= 0.9 ? 'Cobra todo' : aTot >= 0.85 ? 'Cobra Total' : aTemm >= 0.9 ? 'Cobra Temm' : 'No cobra');
const CLASE_COBRO = { 'Cobra todo': 'b-ok', 'Cobra Total': 'b-az', 'Cobra Temm': 'b-az', 'No cobra': 'b-no' };

/* apoyos de tienda (com_ajustes): estado respecto a la última publicación */
let AJ_TIENDA = new Map();
async function cargarApoyosTienda() {
  const aj = es('nomina') ? [] : await todo('com_ajustes', '*', { semana: SEM.semana });
  AJ_TIENDA = new Map(aj.map(a => [String(a.idpdv), a]));
  return aj;
}
const aplicadoEnPago = a => a && a.aprobado && !sinApoyos('prom') && new Date(a.aprobado_en || a.actualizado_en) <= fechaAplicado('prom');
function estadoApoyoTienda(idpdv, ajusteManual) {
  const a = AJ_TIENDA.get(String(idpdv));
  if (!a) return ajusteManual ? 'Quitado, falta aplicar' : '';
  if (!a.aprobado) return 'Pendiente de aprobar';
  return aplicadoEnPago(a) ? 'Aplicado' : 'Aprobado, falta aplicar';
}
const CLASE_APOYO_T = { 'Aplicado': 'b-ok', 'Aprobado, falta aplicar': 'b-az', 'Pendiente de aprobar': 'b-am', 'Quitado, falta aplicar': 'b-no' };
/* alcance de la tienda con los apoyos APROBADOS que todavía no están en el pago (para proyectar la comisión por DN) */
function alcProyectado(idpdv, base) {
  const a = AJ_TIENDA.get(String(idpdv));
  if (!a || !a.aprobado || aplicadoEnPago(a)) return null;
  const v = (x, y) => (x != null ? Number(x) : y);
  return { nat: v(a.altas_nat, base.nat), cuota: v(a.cuota_total, base.cuota), natTemm: v(a.temm_nat, base.natTemm), cuotaTemm: v(a.cuota_temm, base.cuotaTemm) };
}

async function pResumen() {
  const t = SEM.totales || {}, cs = t.cuotas || {}, admin = es('admin') && !semCerrada();
  const aj = await cargarApoyosTienda();
  const monto = m => (cs[m] || {}).comision_promotores || 0, mp = pagaCon('prom');
  const nApl = aj.filter(a => aplicadoEnPago(a)).length, nPorAplicar = aj.filter(a => a.aprobado && !aplicadoEnPago(a)).length, nPend = aj.filter(a => !a.aprobado).length;
  $('#cards').innerHTML = [[`${CUOTAS.original}${mp === 'original' ? ' (paga)' : ''}`, dinero(monto('original')), 'promotores, con los apoyos aplicados', mp === 'original' ? 'nar' : ''],
    [`${CUOTAS.benber}${mp === 'benber' ? ' (paga)' : ''}`, dinero(monto('benber')), 'promotores, con los apoyos aplicados', mp === 'benber' ? 'nar' : ''],
    ['Apoyos de tienda', `${entero(nApl)} aplicados`, `${entero(nPorAplicar)} aprobados sin aplicar · ${entero(nPend)} pendientes de aprobar`, nPorAplicar || nPend ? 'ambar' : 'ok']]
    .map(([l, v, s, c]) => `<div class="card"><div class="lbl">${l}</div><div class="val ${c}">${v}</div><div class="sub">${s}</div></div>`).join('');
  const d = document.createElement('div');
  d.innerHTML = `<p class="note" style="margin-top:0">Semana ${esc(SEM.semana)} · ${esc(SEM.rango)} · promotores se pagan con <b>${esc(CUOTAS[mp])}</b> · publicada ${fecha(SEM.publicado_en)} ${(SEM.publicado_en || '').slice(11, 16)}${SEM.estado === 'previo' ? ' · <b class="ambar">PREVIO</b>' : ''}</p>
    <div class="toolbar">
      ${admin ? `<label>Pagar promotores con <select id="cuotaPagoProm">${['original', 'benber'].map(m => `<option value="${m}"${mp === m ? ' selected' : ''}>${CUOTAS[m]}</option>`).join('')}</select></label><button id="guardaCuotaProm">Guardar cuota de pago</button><span class="grow"></span>` : ''}
      <button id="dlCompleto" class="pri">Descargar archivo completo (3 pestañas)</button></div>`;
  if (admin) d.querySelector('#guardaCuotaProm').onclick = async () => {
    const m = d.querySelector('#cuotaPagoProm').value;
    if (m === mp) return setEstado('Esa ya es la cuota de pago de promotores');
    if (!confirm(`¿Pagar PROMOTORES de ${SEM.semana} con ${CUOTAS[m]} (${dinero(monto(m))})?`)) return;
    const tf = await totalesFrescos();
    const tot = Object.assign({}, tf, { comision_promotores: ((tf.cuotas || {})[m] || {}).comision_promotores || monto(m) });
    const { error } = await sb.from('com_semanas').update({ cuota: m, totales: tot }).eq('semana', SEM.semana);
    if (error) return setEstado(error.message, true);
    Object.assign(SEM, { cuota: m, totales: tot }); const ds = DATOS; await elegirSemana(SEM.semana); DATOS = ds;
    setEstado(`Promotores se pagan ahora con ${CUOTAS[m]}`);
  };
  d.querySelector('#dlCompleto').onclick = () => desgloseProm(['res', 'dn', 'alc']).catch(x => setEstado(x.message, true));
  avisoApoyos(d, 'prom');
  return d;
}

/* ---- Alcance tiendas: Total y Temm (Porta y Pospago no liberan comisión de promotor) ---- */
let FILAS_ALC = [], ORDEN_ALC = { k: null, dir: 1 }, PAG_ALC = 0, FILTRO_ALC = {};
const CAMPO_AJ = { nat: 'altas_nat', cuota: 'cuota_total', natTemm: 'temm_nat', cuotaTemm: 'cuota_temm' };
function calcAlc(f) {
  const d = f.datos || {}, a = AJ_TIENDA.get(String(f.idpdv)) || {};
  const v = (campo, col) => (a[campo] != null ? Number(a[campo]) : Number(d[col] || 0));
  const x = { f, idpdv: f.idpdv, tienda: f.tienda, cadena: f.cadena, region: d.Region || '', supervisor: f.supervisor || '', gerente: f.gerente || '',
    alt: Number(d.AltasTotales || 0), noNat: Number(d.AltasNoNaturales || 0), nat: v('altas_nat', 'TotalNat'), cuota: v('cuota_total', 'TotalCuota'),
    altTemm: Number(d.AltasTotalesTemm || 0), noNatTemm: Number(d.AltasNoNaturalesTemm || 0), natTemm: v('temm_nat', 'TemmNat'), cuotaTemm: v('cuota_temm', 'TemmCuota'),
    ajusteManual: d.AjusteManual || '' };
  return recalcAlc(x);
}
function recalcAlc(x) {
  x.aTot = x.cuota ? x.nat / x.cuota : 0; x.aTemm = x.cuotaTemm ? x.natTemm / x.cuotaTemm : 0;
  x.gap = x.nat - x.cuota; x.gapTemm = x.natTemm - x.cuotaTemm;
  x.cobro = estatusCobro(x.aTot, x.aTemm); x.apoyo = estadoApoyoTienda(x.idpdv, x.ajusteManual);
  return x;
}
const COLS_ALC = [['', 'Semana'], ['idpdv', 'IDPDV'], ['tienda', 'Nombre PDV'], ['cadena', 'Cadena'], ['region', 'Región'], ['supervisor', 'Supervisor'], ['gerente', 'Gerente'],
  ['alt', 'Altas Totales'], ['noNat', 'No Naturales'], ['nat', 'Naturales'], ['cuota', 'Cuota Total'], ['aTot', '% Alcance Total'], ['gap', 'Gap Total'],
  ['altTemm', 'Altas Temm'], ['noNatTemm', 'No Naturales Temm'], ['natTemm', 'Naturales Temm'], ['cuotaTemm', 'Cuota Temm'], ['aTemm', '% Alcance Temm'], ['gapTemm', 'Gap Temm'],
  ['cobro', 'Estatus'], ['comPub', 'Comisión publicada'], ['comSim', 'Comisión simulada'], ['apoyo', 'Apoyo'], ['', '']];
const GRUPOS_ALC = COLS_ALC.map(([k], i) => (i >= 7 && i <= 12 ? 'tot' : i >= 13 && i <= 18 ? 'temm' : k === 'comPub' || k === 'comSim' ? 'com' : ''));
let SIM_ALC = false;
/* Simulación (no se guarda): tiendas cambiadas en Alcance tiendas -> {nat, cuota, natTemm, cuotaTemm}. Se ve en Desglose DN y Resumen promotor.
   Se borra al cambiar de semana o de cuota. */
const SIM_TIENDAS = new Map(); let SIM_CLAVE = '';
function simActiva() {
  const clave = (SEM && SEM.semana) + '|' + VISTA;
  if (clave !== SIM_CLAVE) { SIM_TIENDAS.clear(); SIM_CLAVE = clave; }
  return SIM_ALC && SIM_TIENDAS.size > 0 && !!(SEM.totales || {}).esquema;
}
const avisoSim = () => simActiva() ? ` <span class="avisoSim"><b>Simulación activa:</b> ${entero(SIM_TIENDAS.size)} tienda${SIM_TIENDAS.size === 1 ? '' : 's'} cambiada${SIM_TIENDAS.size === 1 ? '' : 's'} en Alcance tiendas; no se guarda ni cambia el pago. <button class="mini quitarSim">Quitar simulación</button></span>` : '';
document.addEventListener('click', e => { if (e.target.closest('.quitarSim')) { SIM_TIENDAS.clear(); setEstado('Simulación quitada: valores reales.'); abrirTab(activa); } });
async function pAlcances() {
  await cargarApoyosTienda();
  const tiendas = await cargar('tiendas'), esq = (SEM.totales || {}).esquema;
  const LIN = new Map();
  if (esq) for (const l of await cargar('lineas')) { if (!l.idpdv) continue; const k = String(l.idpdv); if (!LIN.has(k)) LIN.set(k, []); LIN.get(k).push(l); }
  const sim = x => {
    const ls = LIN.get(String(x.idpdv)) || [];
    x.comPub = ls.reduce((a, l) => a + (Number(l.comision) || 0), 0);
    x.comSim = esq ? ls.reduce((a, l) => a + comisionDN(l, x, esq).total, 0) : x.comPub;
    return x;
  };
  simActiva();
  const calc = f => {
    const x = calcAlc(f), o = SIM_ALC && SIM_TIENDAS.get(String(f.idpdv));
    if (o) { Object.assign(x, o); recalcAlc(x); }
    return sim(x);
  };
  FILAS_ALC = tiendas.map(calc);
  const admin = es('admin') && !semCerrada(), POR_PAG = 100, puedeSim = !es('nomina') && !!esq;
  if (!puedeSim) SIM_ALC = false;
  const d = document.createElement('div');
  const opciones = k => [...new Set(FILAS_ALC.map(x => x[k]).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b), 'es'));
  const sel = (k, t) => `<select data-f="${k}"><option value="">${t}: todos</option>${opciones(k).map(v => `<option${FILTRO_ALC[k] === v ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
  d.innerHTML = `<div class="toolbar"><input type="search" placeholder="Buscar tienda o IDPDV...">${sel('gerente', 'Gerente')}${sel('supervisor', 'Supervisor')}${sel('cadena', 'Cadena')}${sel('cobro', 'Estatus')}${sel('apoyo', 'Apoyo')}
      ${puedeSim ? `<label class="sim"><input type="checkbox" id="alcSim"${SIM_ALC ? ' checked' : ''}> Solo simular</label><button id="alcSimReset"${SIM_ALC ? '' : ' hidden'}>Quitar simulación</button>` : ''}
      <button id="alcXls">Descargar Alcances PDV</button><span class="info"></span></div>
    <p class="note" id="alcSimNota"${SIM_ALC ? '' : ' hidden'}><b class="ambar">Modo simulación:</b> cambia naturales o cuota y la comisión simulada de la tienda se recalcula al momento. No se guarda nada ni cambia el pago; al apagarlo se regresa a lo real. Lo simulado también se ve en Desglose DN y Resumen promotor (columna "Comisión simulada").</p><p class="note" id="alcSimEstado">${avisoSim()}</p>
    <p class="note">${admin ? 'Cambia naturales o cuota en la celda: el alcance y el estatus se recalculan al momento. Al salir de la celda se guarda como apoyo (pide el motivo) y se aprueba en la pestaña Apoyos, donde se ve cuánto cobraría la tienda.' : 'Alcance de cada tienda con la cuota elegida.'}
      Total cobra desde 85% y Temm desde 90%. Cuota ${esc(CUOTAS[VISTA])}${avisoVista()}.</p>
    <div class="tablewrap alta"><table><thead></thead><tbody></tbody></table></div>
    <div class="pager"><button class="prev">&larr;</button><span class="pg"></span><button class="next">&rarr;</button></div>`;
  const tb = d.querySelector('tbody'), th = d.querySelector('thead');
  let q = '';
  const lista = () => {
    let r = FILAS_ALC.filter(x => Object.entries(FILTRO_ALC).every(([k, v]) => !v || String(x[k]) === v));
    if (q) r = r.filter(x => String(x.tienda).toLowerCase().includes(q) || String(x.idpdv).includes(q));
    if (ORDEN_ALC.k) { const { k, dir } = ORDEN_ALC; r = r.slice().sort((a, b) => (typeof a[k] === 'number' && typeof b[k] === 'number' ? a[k] - b[k] : String(a[k] ?? '').localeCompare(String(b[k] ?? ''), 'es')) * dir); }
    return r;
  };
  const ed = (x, k) => (admin || SIM_ALC) ? `<td class="num"><input type="number" min="0" step="1" data-c="${k}" value="${x[k]}" style="width:60px"${SIM_ALC && x[k] !== calcAlc(x.f)[k] ? ' class="simulado"' : AJ_TIENDA.get(String(x.idpdv)) && AJ_TIENDA.get(String(x.idpdv))[CAMPO_AJ[k]] != null ? ' class="manual"' : ''}></td>` : `<td class="num">${entero(x[k])}</td>`;
  const celSim = x => `<td class="num" data-o="comSim">${Math.abs(x.comSim - x.comPub) > 0.005 ? `<b class="ambar">${dinero(x.comSim)}</b>` : dinero(x.comSim)}</td>`;
  const fila = (x, i) => {
    const a = AJ_TIENDA.get(String(x.idpdv));
    const acc = admin && a ? '<button class="mini" data-rev="1">Revisar</button>' : '';
    return `<tr data-i="${i}"><td>${esc(SEM.semana)}</td><td>${esc(x.idpdv)}</td><td>${esc(x.tienda)}</td><td>${esc(x.cadena)}</td><td>${esc(x.region)}</td><td>${esc(x.supervisor)}</td><td>${esc(x.gerente)}</td>
      <td class="num">${entero(x.alt)}</td><td class="num">${entero(x.noNat)}</td>${ed(x, 'nat')}${ed(x, 'cuota')}<td class="num" data-o="aTot">${pct(x.aTot)}</td><td class="num" data-o="gap">${entero(x.gap)}</td>
      <td class="num">${entero(x.altTemm)}</td><td class="num">${entero(x.noNatTemm)}</td>${ed(x, 'natTemm')}${ed(x, 'cuotaTemm')}<td class="num" data-o="aTemm">${pct(x.aTemm)}</td><td class="num" data-o="gapTemm">${entero(x.gapTemm)}</td>
      <td data-o="cobro"><span class="badge ${CLASE_COBRO[x.cobro]}">${x.cobro}</span></td><td class="num">${dinero(x.comPub)}</td>${celSim(x)}
      <td>${x.apoyo ? `<span class="badge ${CLASE_APOYO_T[x.apoyo]}">${x.apoyo}</span><div class="note" style="margin:2px 0 0">${esc((a && a.nota) || x.ajusteManual || '')}</div>` : ''}</td><td style="white-space:nowrap">${acc}</td></tr>`;
  };
  const pintar = () => {
    const r = lista(), np = Math.max(1, Math.ceil(r.length / POR_PAG)); if (PAG_ALC >= np) PAG_ALC = np - 1;
    th.innerHTML = `<tr>${COLS_ALC.map(([k, t]) => `<th${k ? ` data-k="${k}" style="cursor:pointer"` : ''}>${t}${k && ORDEN_ALC.k === k ? (ORDEN_ALC.dir === 1 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr>`;
    tb.innerHTML = r.slice(PAG_ALC * POR_PAG, PAG_ALC * POR_PAG + POR_PAG).map(x => fila(x, FILAS_ALC.indexOf(x))).join('');
    const sP = r.reduce((a, x) => a + x.comPub, 0), sS = r.reduce((a, x) => a + x.comSim, 0);
    d.querySelector('.info').textContent = `${entero(r.length)} tiendas · ${entero(r.filter(x => x.cobro !== 'No cobra').length)} cobran · publicada ${dinero(sP)}${Math.abs(sS - sP) > 0.005 ? ` · simulada ${dinero(sS)} (${sS >= sP ? '+' : ''}${dinero(sS - sP)})` : ''}`;
    estilarTabla(d.querySelector('table'), { fijas: 3, grupos: GRUPOS_ALC });
    d.querySelector('.pg').textContent = `Página ${PAG_ALC + 1} de ${np}`;
    d.querySelector('.prev').disabled = PAG_ALC <= 0; d.querySelector('.next').disabled = PAG_ALC >= np - 1;
  };
  d.querySelector('input[type=search]').oninput = e => { q = e.target.value.toLowerCase(); PAG_ALC = 0; pintar(); };
  d.querySelectorAll('select[data-f]').forEach(s => s.onchange = () => { FILTRO_ALC[s.dataset.f] = s.value; PAG_ALC = 0; pintar(); });
  d.querySelector('.prev').onclick = () => { PAG_ALC--; pintar(); };
  d.querySelector('.next').onclick = () => { PAG_ALC++; pintar(); };
  d.querySelector('#alcXls').onclick = () => desgloseProm(['alc']).catch(x => setEstado(x.message, true));
  const simBox = d.querySelector('#alcSim');
  const reiniciar = () => { FILAS_ALC = tiendas.map(calc); pintar(); d.querySelector('#alcSimEstado').innerHTML = avisoSim(); };
  if (simBox) {
    simBox.onchange = () => { SIM_ALC = simBox.checked; SIM_TIENDAS.clear(); d.querySelector('#alcSimReset').hidden = !SIM_ALC; d.querySelector('#alcSimNota').hidden = !SIM_ALC; reiniciar();
      setEstado(SIM_ALC ? 'Modo simulación: lo que cambies no se guarda.' : 'Simulación apagada: valores reales.'); };
    d.querySelector('#alcSimReset').onclick = () => { SIM_TIENDAS.clear(); reiniciar(); };
  }
  th.onclick = e => { const c = e.target.closest('th[data-k]'); if (!c) return; ORDEN_ALC = ORDEN_ALC.k === c.dataset.k ? { k: c.dataset.k, dir: -ORDEN_ALC.dir } : { k: c.dataset.k, dir: 1 }; pintar(); };
  tb.addEventListener('input', e => {
    const inp = e.target.closest('input[data-c]'); if (!inp) return;
    const tr = inp.closest('tr'), x = FILAS_ALC[+tr.dataset.i];
    x[inp.dataset.c] = inp.value === '' ? 0 : Number(inp.value); recalcAlc(x); sim(x);
    if (SIM_ALC) {
      const r0 = calcAlc(x.f), v = { nat: x.nat, cuota: x.cuota, natTemm: x.natTemm, cuotaTemm: x.cuotaTemm };
      if (Object.keys(v).every(k => v[k] === r0[k])) SIM_TIENDAS.delete(String(x.idpdv)); else SIM_TIENDAS.set(String(x.idpdv), v);
      d.querySelector('#alcSimEstado').innerHTML = avisoSim();
    }
    tr.querySelector('[data-o="comSim"]').outerHTML = celSim(x);
    tr.querySelector('[data-o="aTot"]').textContent = pct(x.aTot); tr.querySelector('[data-o="gap"]').textContent = entero(x.gap);
    tr.querySelector('[data-o="aTemm"]').textContent = pct(x.aTemm); tr.querySelector('[data-o="gapTemm"]').textContent = entero(x.gapTemm);
    tr.querySelector('[data-o="cobro"]').innerHTML = `<span class="badge ${CLASE_COBRO[x.cobro]}">${x.cobro}</span>`;
  });
  tb.addEventListener('change', async e => {
    const inp = e.target.closest('input[data-c]'); if (!inp) return;
    if (SIM_ALC) { inp.classList.add('simulado'); pintar(); return; }
    const i = +inp.closest('tr').dataset.i, x = FILAS_ALC[i], prev = AJ_TIENDA.get(String(x.idpdv)) || {};
    const nota = prev.nota || prompt(`Motivo del apoyo para ${x.tienda} (${x.idpdv}):`, '');
    if (!nota) { FILAS_ALC[i] = calc(x.f); pintar(); return setEstado('Apoyo no guardado: falta el motivo', true); }
    const fila_ = { semana: SEM.semana, idpdv: x.idpdv, altas_nat: prev.altas_nat ?? null, cuota_total: prev.cuota_total ?? null, temm_nat: prev.temm_nat ?? null,
      cuota_temm: prev.cuota_temm ?? null, porta_nat: prev.porta_nat ?? null, cuota_porta: prev.cuota_porta ?? null, pospago: prev.pospago ?? null, cuota_pospago: prev.cuota_pospago ?? null,
      nota, usuario: YO.nombre || '', actualizado_en: new Date().toISOString(), aprobado: false, aprobado_por: null, aprobado_en: null };
    fila_[CAMPO_AJ[inp.dataset.c]] = inp.value === '' ? null : Number(inp.value);
    const { error } = await sb.from('com_ajustes').upsert(fila_, { onConflict: 'semana,idpdv' });
    if (error) return setEstado(error.message, true);
    AJ_TIENDA.set(String(x.idpdv), fila_); FILAS_ALC[i] = calc(x.f); pintar();
    setEstado(`Apoyo de ${x.tienda} guardado: falta aprobarlo en Apoyos.`); contarApoyos().catch(() => {});
  });
  tb.addEventListener('click', e => { if (e.target.closest('button[data-rev]')) abrirTab('apP'); });
  pintar();
  return d;
}

/* ---- columnas del archivo de 3 pestañas (mismo formato que "Base Desglose GB") ---- */
const COLS_RES_PROM = ['Columna1', 'IDPDV', 'NOMBRE DE PUNTO DE VENTA', 'Usuario FW', 'Nombre Usuario FW', 'GERENTE / LIDER', 'SUPERVISOR', 'Temm Prom', 'Temm No Natural Prom', 'Temm Natural Prom',
  'Altas Totales Prom', 'Altas No Natural Prom', 'Altas Natural Prom', 'Temm Total PDV', 'Temm No Natural PDV', 'Temm Natural PDV', 'Cuota Temm PDV', '% Alcance Temm',
  'Altas Totales PDV', 'Altas No Natural PDV', 'Altas Natural PDV', 'Cuota Total PDV', '% Alcance Total', 'Comision Temm Prom', 'Comision Prepago Prom', 'Comision Total Prom'];
const COLS_DN = ['Semana Año', 'IDPDV', 'NombrePDV', 'Cadena', 'Region', 'Gerente', 'Supervisor', 'Lider', 'DNS', 'DN', 'UsuarioRegistro', 'Promotor', 'IDPDVRegistro', 'FechaRegistro',
  'HoraRegistro', 'MontoRecargaRegistro', 'MontoEquipoRegistro', 'ProductoRegistro', 'FechaEnvioDNI', 'HoraEnvioDNI', 'NumeroRecargas', 'RecargaAcumulada', 'DetalleRecargas',
  'VinculacionSemanaVencida', 'VinculacionActual', 'IDPDVAlta', 'SemanaAlta', 'FechaAlta', 'SerieICC', 'ICC', 'SerieIMEI', 'IMEI', 'Modelo', 'MontoPagoAlta', 'PVP', 'Producto_Alta',
  'FechaAltaTelefonica', 'EstatusTelefonica', 'EstatusComision', 'Fuente_Origen', 'Altas Total', 'Altas Naturales', 'Cuota Total', 'Alcance Total', 'Temm Total', 'Temm Naturales',
  'Cuota Temm', 'Alcance Temm', 'Comision Temm', 'Comision Prepago', 'Comision Total'];
const COLS_ALC_PDV = ['IDPDV', 'NombrePDV', 'Cadena', 'Region', 'Gerente', 'Supervisor', 'RegistrosTotales', 'AltasTotales', 'Natural', 'RegistroDestiempo', 'RegistroSemAnterior', 'RegistroSemPosterior',
  'Impulso', 'Dni', 'NoRegistro', 'NoProforma', 'AltaSemanaDiferente', 'NoAsignacionPDV', 'AltasNoNaturales', 'AltasNaturales', 'CuotaTotalBenber', 'AlcanceTotalBenber', 'GapTotalBenber',
  'RegistrosTemm', 'AltasTotalesTemm', 'NaturalTemm', 'RegistroDestiempoTemm', 'RegistroSemAnteriorTemm', 'RegistroSemPosteriorTemm', 'ImpulsoTemm', 'DniTemm', 'NoRegistroTemm',
  'NoProformaTemm', 'AltaSemanaDiferenteTemm', 'NoAsignacionPDVTemm', 'AltasNoNaturalesTemm', 'AltasNaturalesTemm', 'CuotaTemmBenber', 'AlcanceTemmBenber', 'GapTemmBenber'];
function filasResumenProm(pr) {
  return pr.map(f => Object.assign({}, f.datos || {}, { 'Columna1': `${f.idpdv}${f.usuario_fw}`, IDPDV: f.idpdv, 'NOMBRE DE PUNTO DE VENTA': f.tienda, 'Usuario FW': f.usuario_fw,
    'Nombre Usuario FW': f.promotor, 'GERENTE / LIDER': f.gerente, SUPERVISOR: f.supervisor, 'Temm Prom': f.temm, 'Temm Natural Prom': f.temm_nat, 'Altas Totales Prom': f.altas,
    'Altas Natural Prom': f.altas_nat, 'Cuota Temm PDV': f.cuota_temm, '% Alcance Temm': f.alcance_temm, 'Cuota Total PDV': f.cuota_total, '% Alcance Total': f.alcance_total,
    'Comision Temm Prom': f.comision_temm, 'Comision Prepago Prom': f.comision_prepago, 'Comision Total Prom': f.comision, _usuario: f.usuario_fw }))
    .sort((a, b) => String(a['GERENTE / LIDER']).localeCompare(String(b['GERENTE / LIDER'])) || String(a.SUPERVISOR).localeCompare(String(b.SUPERVISOR)) || String(a['NOMBRE DE PUNTO DE VENTA']).localeCompare(String(b['NOMBRE DE PUNTO DE VENTA'])));
}
/* proyectar=true: tiendas con apoyo APROBADO sin aplicar llevan la comisión recalculada (columna "Apoyo por aplicar") */
function filasDN(li, proyectar) {
  const esq = (SEM.totales || {}).esquema, SIM_ON = proyectar && simActiva();
  return li.filter(f => f.idpdv).map(f => {
    const d = f.datos || {}, icc = String(d.ICC || ''), imei = d.IMEI ? String(Math.round(Number(d.IMEI)) || d.IMEI) : '';
    const r = Object.assign({}, d, { IDPDV: f.idpdv, NombrePDV: f.tienda, Cadena: f.cadena, Gerente: f.gerente, Supervisor: f.supervisor, DNS: dns(f.dn), DN: f.dn,
      UsuarioRegistro: f.usuario_fw || 'NO REGISTRO', Promotor: f.promotor || 'NO REGISTRO', FechaRegistro: f.fecha_registro, FechaAlta: f.fecha_alta,
      SerieICC: icc.length >= 5 ? '***************' + icc.slice(-5) : null, SerieIMEI: imei.length >= 8 ? imei.slice(0, 4) + '*******' + imei.slice(-4) : null,
      MontoPagoAlta: f.monto, PVP: f.pvp, Producto_Alta: f.producto, EstatusComision: f.estatus, 'Comision Temm': f.comision_temm, 'Comision Prepago': f.comision_prepago, 'Comision Total': f.comision,
      'Apoyo por aplicar': '', _pub: f.comision });
    if (proyectar && esq) {
      const base = alcDeLinea(d), alc = alcProyectado(f.idpdv, base);
      if (alc) {
        const c = comisionDN(f, alc, esq);
        Object.assign(r, { 'Altas Naturales': alc.nat, 'Cuota Total': alc.cuota, 'Alcance Total': c.aTot, 'Temm Naturales': alc.natTemm, 'Cuota Temm': alc.cuotaTemm, 'Alcance Temm': c.aTemm,
          'Comision Temm': c.temm, 'Comision Prepago': c.prepago, 'Comision Total': c.total,
          'Apoyo por aplicar': Math.abs(c.total - (f.comision || 0)) > 0.005 ? `Sí (publicado ${dinero(f.comision || 0)})` : 'Sí, sin cambio en esta venta' });
      }
    }
    if (SIM_ON) { const o = SIM_TIENDAS.get(String(f.idpdv)); r['Comisión simulada'] = o ? comisionDN(f, o, esq).total : r['Comision Total']; }
    return r;
  });
}
const filasAlcPDV = ti => ti.map(f => Object.assign({}, f.datos || {}, { IDPDV: f.idpdv, NombrePDV: f.tienda, Cadena: f.cadena, Gerente: f.gerente, Supervisor: f.supervisor }));

/* hojas: 'res' (Resumen promotor), 'dn' (Desglose Comisiones), 'alc' (Alcances PDV). Sale lo PUBLICADO (lo que se paga). */
async function desgloseProm(hojas = ['res', 'dn', 'alc']) {
  setEstado('Armando archivo...');
  const wb = XLSX.utils.book_new();
  if (hojas.includes('res')) {
    const fr = filasResumenProm(await cargar('promotores'));
    const w1 = hojaXls(COLS_RES_PROM, fr, { fh: 7, ft: 6, ocultas: ['Columna1'], totales: COLS_RES_PROM.slice(7, 13).concat(COLS_RES_PROM.slice(23)),
      anchos: { 'NOMBRE DE PUNTO DE VENTA': 36, 'Nombre Usuario FW': 34, 'GERENTE / LIDER': 30, SUPERVISOR: 30 } });
    for (let r = 1; r <= 4; r++) for (let j = 0; j < COLS_RES_PROM.length; j++) { const c = XLSX.utils.encode_col(j) + r; w1[c] = w1[c] || { t: 's', v: '' }; w1[c].s = { fill: { fgColor: { rgb: NAR } } }; }
    etiqueta(w1, 'C1', 'DESGLOSE PROMOTORES (COMISIONES)', { font: { bold: true, sz: 22, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: NAR } } });
    etiqueta(w1, 'C3', `Sem ${numSem()}  (${SEM.rango})${sufCuota()}`, { font: { bold: true, sz: 16, color: { rgb: OSC } }, fill: { fgColor: { rgb: NAR } } });
    [[7, 6, 'ALTAS TEMM Y TOTALES PROMOTOR'], [13, 10, 'ALCANCES TEMM Y TOTALES PDV'], [23, 3, 'COMISION PROMOTOR']].forEach(([j0, k, txt]) => {
      for (let j = j0; j < j0 + k; j++) { const c = XLSX.utils.encode_col(j) + 5; w1[c] = { t: 's', v: j === j0 ? txt : '', s: { font: { bold: true, color: { rgb: 'FFFFFF' } }, fill: { fgColor: { rgb: OSC } } } }; }
    });
    w1['!merges'] = [{ s: { r: 0, c: 2 }, e: { r: 1, c: 7 } }, { s: { r: 2, c: 2 }, e: { r: 3, c: 7 } }];
    XLSX.utils.book_append_sheet(wb, w1, 'Resumen');
  }
  if (hojas.includes('dn')) {
    const fd = filasDN(await cargar('lineas'), false);
    const w2 = hojaXls(COLS_DN, fd, { fh: 2, ft: 1, totales: ['Comision Temm', 'Comision Prepago', 'Comision Total'],
      anchos: { NombrePDV: 32, Gerente: 28, Supervisor: 28, Lider: 26, Promotor: 30, DetalleRecargas: 28, Modelo: 28 } });
    [[10, 'REGISTROS FIELDWY'], [18, "DNI'S"], [25, 'ALTAS PROFORMA'], [36, 'ESTATUS'], [40, 'ALCANCES']].forEach(([j, t]) => etiqueta(w2, XLSX.utils.encode_col(j) + 1, t, { font: { bold: true, color: { rgb: NAR } } }));
    const prom = k => { const v = fd.map(f => Number(f[k])).filter(x => x > 0); return v.length ? v.reduce((a, x) => a + x, 0) / v.length : 0; };
    etiqueta(w2, 'AG1', 'Ticket Promedio:', { font: { bold: true } });
    w2.AH1 = { t: 'n', v: prom('MontoPagoAlta'), z: '0' }; w2.AI1 = { t: 'n', v: prom('PVP'), z: '"$"#,##0.00' };
    XLSX.utils.book_append_sheet(wb, w2, 'Desglose Comisiones');
  }
  if (hojas.includes('alc')) {
    XLSX.utils.book_append_sheet(wb, hojaXls(COLS_ALC_PDV, filasAlcPDV(await cargar('tiendas')), { fh: 2, ft: 1, totales: COLS_ALC_PDV.slice(6).filter(c => !c.startsWith('Alcance')), anchos: { NombrePDV: 32, Gerente: 28, Supervisor: 28 } }), 'Alcances PDV');
  }
  wb.Workbook = { WBProps: {} };
  const nombre = hojas.length === 3 ? 'Desglose Comisiones Promotoria' : hojas[0] === 'res' ? 'Resumen Promotor' : hojas[0] === 'dn' ? 'Desglose DN Promotoria' : 'Alcances PDV';
  XLSX.writeFile(wb, `${nombre} - Sem ${numSem()} (${SEM.rango}) - ${modoArchivo()}${sufCuota()}.xlsx`);
  setEstado('');
}

/* ---- Desglose DN: todo el detalle de cada venta; con apoyos aprobados sin aplicar muestra la comisión recalculada ---- */
const tipoColDN = c => (c.startsWith('Comision') || c === 'MontoPagoAlta' || c === 'PVP' ? '$' : c.startsWith('Alcance') ? '%' : c.startsWith('Fecha') ? 'f' : '');
async function pDesgloseDN() {
  await cargarApoyosTienda();
  const filas = filasDN(await cargar('lineas'), true), simOn = simActiva();
  const pend = filas.filter(r => r['Apoyo por aplicar']).length;
  const t = tabla({ filas, filtros: ['Gerente', 'Supervisor', 'EstatusComision', 'Producto_Alta', 'Apoyo por aplicar'],
    extra: '<button class="dlDN">Descargar Desglose DN</button>',
    nota: `Detalle de cada venta en el orden del archivo, con la comisión de cada una si llegó al alcance. ${pend ? `<b class="ambar">${entero(pend)} ventas de tiendas con apoyo aprobado sin aplicar ya muestran la comisión recalculada (columna "Apoyo por aplicar"); entran al pago al aplicarlos en la pestaña Apoyos.</b>` : ''} La descarga sale con lo publicado.${avisoVista()}${avisoSim()}`,
    cols: [...COLS_DN, ...(simOn ? ['Comisión simulada'] : []), 'Apoyo por aplicar'].map(c => ({ k: c, t: c, tipo: c === 'Comisión simulada' ? '$' : tipoColDN(c) })),
    total: simOn ? { k: 'Comisión simulada', pub: '_pub', t: 'Total simulado', dif: 'diferencia contra lo publicado' } : { k: 'Comision Total', pub: '_pub' },
    estilo: { fijas: 3, grupoDe: k => (['Altas Total', 'Altas Naturales', 'Cuota Total', 'Alcance Total'].includes(k) ? 'tot'
      : ['Temm Total', 'Temm Naturales', 'Cuota Temm', 'Alcance Temm'].includes(k) ? 'temm' : /^Comisi/.test(k) ? 'com' : '') } });
  t.querySelector('.dlDN').onclick = () => desgloseProm(['dn']).catch(x => setEstado(x.message, true));
  return t;
}

/* ---- Resumen promotor: lo que vendió cada promotor en cada tienda y si comisiona ---- */
async function pResumenProm() {
  const filas = filasResumenProm(await cargar('promotores')).map(r => Object.assign(r, { Comisiona: (r['Comision Total Prom'] || 0) > 0 ? 'Sí' : 'No' }));
  const simOn = simActiva();
  if (simOn) {   // tiendas simuladas: comisión de cada promotor = suma de sus ventas con el alcance simulado; las demás, lo publicado
    const esq = SEM.totales.esquema, suma = new Map();
    for (const l of await cargar('lineas')) {
      const o = SIM_TIENDAS.get(String(l.idpdv)); if (!o) continue;
      const k = l.idpdv + '|' + (l.usuario_fw || 'NO REGISTRO'); suma.set(k, (suma.get(k) || 0) + comisionDN(l, o, esq).total);
    }
    for (const r of filas) r['Comisión simulada'] = SIM_TIENDAS.has(String(r.IDPDV)) ? (suma.get(r.IDPDV + '|' + (r._usuario || 'NO REGISTRO')) || 0) : (r['Comision Total Prom'] || 0);
  }
  const puedeDetalle = !es('nomina');
  const cols = COLS_RES_PROM.filter(c => c !== 'Columna1').map(c => ({ k: c, t: c, tipo: c.startsWith('Comision') ? '$' : c.startsWith('%') ? '%' : '' }));
  cols.splice(6, 0, { k: 'Comisiona', t: 'Comisiona' });
  if (simOn) cols.push({ k: 'Comisión simulada', t: 'Comisión simulada', tipo: '$', soloPantalla: true });
  cols.push({ k: '_pdf', t: '', soloPantalla: true, html: f => f._usuario && f._usuario !== 'NO REGISTRO' ? `<button class="mini" data-u="${esc(f._usuario)}">Estado de cuenta</button>` : '' });
  const t = tabla({ filas, filtros: ['GERENTE / LIDER', 'SUPERVISOR', 'Comisiona'],
    extra: '<button class="dlRes">Descargar Resumen promotor</button><button class="pdfTodos">Imprimir estados de cuenta (filtrados)</button>',
    nota: `Una fila por promotor y tienda: lo que vendió, el alcance de la tienda y lo que comisiona.${avisoVista()}${avisoSim()}`,
    cols, alPintar: tb => tb.querySelectorAll('button[data-u]').forEach(b => b.onclick = () => imprimir([b.dataset.u], puedeDetalle)),
    total: simOn ? { k: 'Comisión simulada', pub: 'Comision Total Prom', t: 'Total simulado', dif: 'diferencia contra lo publicado' } : { k: 'Comision Total Prom' },
    estilo: { fijas: 2, grupoDe: k => (/^Comisi/.test(k) ? 'com' : /Temm/.test(k) ? 'temm' : /^Altas|Cuota Total|Alcance Total/.test(k) ? 'tot' : '') } });
  t.querySelector('.dlRes').onclick = () => desgloseProm(['res']).catch(x => setEstado(x.message, true));
  t.querySelector('.pdfTodos').onclick = () => {
    const us = [...new Set(t.filtradas().map(f => f._usuario).filter(u => u && u !== 'NO REGISTRO'))];
    if (us.length > 300 && !confirm(`Son ${us.length} estados de cuenta. ¿Continuar?`)) return;
    imprimir(us, puedeDetalle);
  };
  return t;
}



async function imprimir(usuarios, conDetalle) {
  const pr = await cargar('promotores'), li = conDetalle ? await cargar('lineas') : [];
  const logo = window.GB_LOGO || '';
  const hojas = usuarios.map(u => {
    const filas = pr.filter(f => f.usuario_fw === u), nombre = filas[0]?.promotor || u;
    const total = filas.reduce((a, f) => a + (f.comision || 0), 0);
    const lineas = li.filter(l => l.usuario_fw === u).sort((a, b) => String(a.fecha_alta || '').localeCompare(String(b.fecha_alta || '')));
    return `<div class="hoja"><div class="enc"><img src="${logo}"><div><h2>Estado de cuenta de comisiones</h2>
        <div>Semana ${esc(SEM.semana)} · ${esc(SEM.rango)}${SEM.estado === 'previo' ? ' · PREVIO (puede cambiar)' : ''}</div></div></div>
      <div><b>${esc(nombre)}</b> · Usuario ${esc(u)}</div>
      <h3>Por tienda</h3><table><thead><tr><th>Tienda</th><th>Altas</th><th>Altas nat.</th><th>Temm</th><th>Cuota tienda</th><th>% Alcance</th><th>% Alcance Temm</th><th>Com. Temm</th><th>Com. Prepago</th><th>Comisión</th></tr></thead><tbody>
      ${filas.map(f => `<tr><td>${esc(f.tienda)}</td><td>${entero(f.altas)}</td><td>${entero(f.altas_nat)}</td><td>${entero(f.temm)}</td><td>${entero(f.cuota_total)}</td><td>${pct(f.alcance_total)}</td><td>${pct(f.alcance_temm)}</td><td>${dinero(f.comision_temm)}</td><td>${dinero(f.comision_prepago)}</td><td>${dinero(f.comision)}</td></tr>`).join('')}
      </tbody></table>
      <div class="total">Total a pagar: ${dinero(total)}</div>
      ${conDetalle ? `<h3>Detalle de líneas (${lineas.length})</h3><table><thead><tr><th>DN</th><th>Tienda</th><th>Fecha registro</th><th>Fecha alta</th><th>Producto</th><th>Estatus</th><th>Motivo</th><th>Comisión</th></tr></thead><tbody>
        ${lineas.map(l => `<tr><td>${esc(l.dn)}</td><td>${esc(l.tienda)}</td><td>${fecha(l.fecha_registro)}</td><td>${fecha(l.fecha_alta)}</td><td>${esc(l.producto)}</td><td>${esc(l.estatus)}</td><td>${esc(l.motivo || '')}</td><td>${dinero(l.comision)}</td></tr>`).join('')}
        </tbody></table>` : ''}
      <div class="pie">Para cualquier aclaración comunícate con tu supervisor antes del cierre de pago. Grupo Benber.</div></div>`;
  });
  $('#imprimir').innerHTML = hojas.join('');
  setTimeout(() => window.print(), 300);
}

async function pLineas() {
  const li = await cargar('lineas');
  const acl = await cargar('aclaraciones'), yaAcl = new Set(acl.map(a => String(a.dn)));
  const t = tabla({
    filas: li, filtros: ['grupo', 'estatus', 'causa', 'gerente', 'supervisor', 'cadena'], exportar: 'Lineas',
    nota: '"Habría pagado" es una estimación de lo que la línea pagaría si Telefónica la hubiera validado.',
    cols: [
      { k: 'dn', t: 'DN' }, { k: 'tienda', t: 'Tienda' }, { k: 'idpdv', t: 'IDPDV' }, { k: 'promotor', t: 'Promotor' }, { k: 'usuario_fw', t: 'Usuario FW' },
      { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' }, { k: 'cadena', t: 'Cadena' },
      { k: 'grupo', t: 'Grupo', html: f => f.grupo ? `<span class="badge ${GRUPO_CLASE[f.grupo] || 'b-gr'}">${esc(f.grupo)}</span>` : '' },
      { k: 'estatus', t: 'Estatus' }, { k: 'motivo', t: 'Motivo' }, { k: 'causa', t: 'Causa' }, { k: 'producto', t: 'Producto' },
      { k: 'fecha_registro', t: 'Fecha registro', tipo: 'f' }, { k: 'fecha_alta', t: 'Fecha alta', tipo: 'f' }, { k: 'monto', t: 'Monto alta', tipo: '$' },
      { k: 'ajuste', t: 'Ajuste manual' },
      { k: 'comision', t: 'Comisión', tipo: '$' }, { k: 'potencial', t: 'Habría pagado', tipo: '$' },
      { k: '_acl', t: '', soloPantalla: true, html: f => f.dn == null ? '' : yaAcl.has(String(f.dn)) ? '<span class="badge b-az">En aclaración</span>' : `<button class="mini" data-dn="${esc(f.dn)}">Aclarar</button>` },
    ],
    alPintar: tb => tb.querySelectorAll('button[data-dn]').forEach(b => b.onclick = async () => {
      const f = li.find(x => String(x.dn) === b.dataset.dn);
      const nota = prompt(`Aclaración del DN ${f.dn} (${f.tienda}). Escribe el motivo:`, f.motivo || '');
      if (nota === null) return;
      const fila = { semana: SEM.semana, dn: f.dn, idpdv: f.idpdv, gerente: f.gerente, supervisor: f.supervisor, motivo: f.motivo || f.estatus, monto: f.potencial, nota, estado: 'Pendiente' };
      const { error } = await sb.from('com_aclaraciones').insert(fila);
      if (error) { setEstado(error.message, true); return; }
      acl.push(fila); yaAcl.add(String(f.dn)); t.redibujar(); setEstado('Aclaración registrada');
    }),
  });
  return t;
}

async function pTiendas() {
  const ti = (await cargar('tiendas')).map(f => Object.assign({}, f.datos || {}, f));
  return tabla({
    filas: ti, filtros: ['gerente', 'supervisor', 'cadena', 'ProformaDiferente'], exportar: 'Tiendas',
    nota: 'Altas contra registros y contra la proforma, la cuota Benber, la de Telefónica y la de la proforma (solo para comparar).' + avisoVista(),
    cols: [
      { k: 'idpdv', t: 'IDPDV' }, { k: 'tienda', t: 'Tienda' }, { k: 'cadena', t: 'Cadena' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'RegistrosTotales', t: 'Registros', tipo: 'n' }, { k: 'AltasTotales', t: 'Altas', tipo: 'n' }, { k: 'AltasProforma', t: 'Altas proforma', tipo: 'n' },
      { k: 'DifProforma', t: 'Dif. vs proforma', tipo: 'n' }, { k: 'AltasNaturales', t: 'Altas nat.', tipo: 'n' },
      { k: 'ModoCuota', t: 'Cuota usada' }, { k: 'CuotaTotalBenber', t: 'Cuota usada (total)', tipo: 'n' },
      { k: 'CuotaTotalAgencia', t: 'Cuota Benber', tipo: 'n' }, { k: 'CuotaTotalOriginal', t: 'Cuota Telefónica', tipo: 'n' }, { k: 'CuotaTotalProforma', t: 'Cuota proforma', tipo: 'n' },
      { k: 'CuotaTemmBenber', t: 'Temm usada', tipo: 'n' }, { k: 'CuotaTemmAgencia', t: 'Temm Benber', tipo: 'n' }, { k: 'CuotaTemmOriginal', t: 'Temm Telefónica', tipo: 'n' }, { k: 'CuotaTemmProforma', t: 'Temm proforma', tipo: 'n' },
      { k: 'ProformaDiferente', t: 'Proforma vs Telefónica', html: f => f.ProformaDiferente ? `<span class="badge ${f.ProformaDiferente === 'Igual' ? 'b-ok' : f.ProformaDiferente === 'Diferente' ? 'b-no' : 'b-gr'}">${esc(f.ProformaDiferente)}</span>` : '' },
      { k: 'AlcanceTotalBenber', t: '% Alcance', tipo: '%' }, { k: 'AlcanceTemmBenber', t: '% Alcance Temm', tipo: '%' },
      { k: 'Comision benber', t: 'Com. cuota Benber', tipo: '$' }, { k: 'Comision original', t: 'Com. cuota Telefónica', tipo: '$' },
      { k: 'Observaciones', t: 'Observaciones' },
    ],
  });
}

async function pAclaraciones() {
  const acl = await cargar('aclaraciones'), admin = es('admin');
  const ti = Object.fromEntries((await cargar('tiendas')).map(t => [t.idpdv, t.tienda]));
  acl.forEach(a => a.tienda = ti[a.idpdv] || '');
  const t = tabla({
    filas: acl, filtros: ['estado', 'motivo', 'gerente', 'supervisor'], exportar: 'Aclaraciones',
    nota: admin ? 'Cambia el estado o la nota y se guarda al momento. "Descargar Excel" baja lo filtrado para enviarlo a Telefónica.'
      : 'Líneas en aclaración con Telefónica. Para levantar una nueva, ve a Líneas (DN) y usa "Aclarar".',
    cols: [
      { k: 'dn', t: 'DN' }, { k: 'idpdv', t: 'IDPDV' }, { k: 'tienda', t: 'Tienda' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'motivo', t: 'Motivo' }, { k: 'monto', t: 'Monto estimado', tipo: '$', html: f => f.monto ? dinero(f.monto) : '' },
      { k: 'estado', t: 'Estado', html: f => admin ? `<select data-e="${esc(f.dn)}">${ESTADOS_ACL.map(e => `<option${e === f.estado ? ' selected' : ''}>${e}</option>`).join('')}</select>` : `<span class="badge ${CLASE_ACL[f.estado]}">${esc(f.estado)}</span>` },
      { k: 'nota', t: 'Nota', html: f => admin ? `<input data-n="${esc(f.dn)}" value="${esc(f.nota)}" style="width:260px">` : esc(f.nota) },
      { k: 'actualizado_en', t: 'Actualizado', tipo: 'f' },
    ],
    alPintar: tb => {
      if (!admin) return;
      const guardar = async (dn, cambio) => {
        const { error } = await sb.from('com_aclaraciones').update(Object.assign(cambio, { actualizado_en: new Date().toISOString() })).eq('semana', SEM.semana).eq('dn', dn);
        if (error) return setEstado(error.message, true);
        Object.assign(acl.find(a => String(a.dn) === String(dn)), cambio); setEstado('Guardado');
      };
      tb.querySelectorAll('select[data-e]').forEach(s => s.onchange = () => guardar(s.dataset.e, { estado: s.value }));
      tb.querySelectorAll('input[data-n]').forEach(i => i.onchange = () => guardar(i.dataset.n, { nota: i.value }));
    },
  });
  return t;
}

/* ---------- operativos: desglose con apoyos de cuota por puesto, layout y resumen ---------- */
/* Escalas y candado iguales a operativos_general.py: el portal recalcula en vivo al editar una cuota. */
const ESC_OPER = {
  gerente: { general: [[1, 2000], [0.9, 1500], [0.8, 1000]], temm: [[1, 2000], [0.9, 1500], [0.8, 1000]], porta: [[1, 2000], [0.9, 1500], [0.8, 1000]] },
  supervisor: { general: [[1, 1500], [0.9, 1000], [0.85, 500]], temm: [[1.1, 1500], [1, 1000], [0.9, 500]], porta: [[1.2, 1500], [1.1, 1000], [1, 500]] },
};
ESC_OPER.subdirector = ESC_OPER.gerente;
const NIVEL_TXT = { supervisor: 'Supervisor', gerente: 'Gerente', subdirector: 'Subdirector' };
/* Cuota de pago de operativos POR PRODUCTO (Elías 2026-12-07): totales.cuota_oper_prod = {tot, temm, porta, pos} -> 'original' | 'benber'.
   Solo cambia el set de pago (cuota_oper = la de Total): cada producto toma la cuota sin apoyo ("<col> Real") del set elegido;
   si el puesto trae apoyo de cuota en ese producto, manda el apoyo. El otro set queda puro. Igual que publicar_comisiones.mezclar_operativos. */
const PROD_OPER = { tot: 'Cuota Total Sem', temm: 'Cuota Temm Sem', porta: 'Cuota Porta Sem', pos: 'Cuota Pospago Sem' };
const PROD_TXT = { tot: 'Total', temm: 'Temm', porta: 'Porta', pos: 'Pospago' };
const CU_PROD = { tot: 'c_tot', temm: 'c_temm', porta: 'c_porta', pos: 'c_pos' };
const CORTO_CU = { original: 'Telefónica', benber: 'Benber' };
function mezclaOper() {
  const p = (SEM.totales || {}).cuota_oper_prod || {}, b = pagaCon('oper');
  return Object.fromEntries(Object.keys(PROD_OPER).map(k => [k, p[k] || b]));
}
function txtCuotaOper(prod = mezclaOper()) {
  const otros = Object.keys(prod).filter(k => prod[k] !== prod.tot);
  return CUOTAS[prod.tot] + otros.map(k => ` + ${PROD_TXT[k]} ${CORTO_CU[prod[k]]}`).join('');
}
const idxOper = rows => new Map(rows.filter(r => r.nivel !== 'piso').map(r => [r.nivel + '|' + r.nombre, r]));
/* Tiendas No resurtible (Elektra) y No operando SIN venta (Elías 2026-12-16): con totales.oper_sin_nr los operativos se miden sin su cuota
   ("<col> Real Sin NR", la manda el motor). Las que vendieron se quedan completas. Cada puesto guarda con qué base quedó en datos['Sin NR']. */
// desde 26-S50 salen por omisión (Elías 2026-12-28); antes, lo que la semana ya tenía guardado
const sinNR = () => { const t = SEM.totales || {}; return SEM.semana >= '26-S50' ? !t.oper_con_nr : !!t.oper_sin_nr; };
const realOper = (r, col, nr) => { const d = (r && r.datos) || {}, real = d[col + ' Real'] ?? d[col] ?? 0; return Number(nr ? d[col + ' Real Sin NR'] ?? real : real); };
/* cuotas de un puesto del set m: sin apoyo (según la fuente elegida) y con el apoyo que ya traiga aplicado */
function cuotasOper(o, m, prod, IDX, nr = sinNR()) {
  const d = o.datos || {}, nrAntes = d['Sin NR'] === true, sinAp = {}, con = {}, fuente = {};
  for (const [p, col] of Object.entries(PROD_OPER)) {
    const de = (src, q = nr) => (src === m ? realOper(o, col, q) : realOper(IDX[src].get(o.nivel + '|' + o.nombre) || o, col, q));
    const antes = de(d[col.replace(' Sem', ' Fuente')] || m, nrAntes), ahora = (prod && prod[p]) || m;
    const apoyo = Number(d[col] ?? 0) !== antes;          // el puesto trae un apoyo de cuota aplicado en este producto
    sinAp[CU_PROD[p]] = de(ahora); con[CU_PROD[p]] = apoyo ? Number(d[col]) : de(ahora); fuente[p] = ahora;
  }
  return { sinAp, con, fuente };
}
const baseOper = o => { const d = o.datos || {}, n = k => Number(d[k] || 0);
  return { nivel: o.nivel, nat_tot: n('Altas Totales Naturales'), nat_temm: n('Temm Natural'), nat_porta: n('Porta Natural'), alt_pos: n('Altas Pospago') }; };
/* un puesto del set m con el apoyo a (null = sin apoyo): lo usan aplicarApoyosRapido y la lista de Apoyos */
function operCon(o, m, prodM, IDX, a) {
  const base = baseOper(o), cm = cuotasOper(o, m, prodM, IDX), real = cm.sinAp, pg = a ? (a.paga ?? null) : null;
  const cu = Object.fromEntries(Object.keys(CAMPO_CUOTA).map(k => [k, a && a[CAMPO_CUOTA[k]] != null ? Number(a[CAMPO_CUOTA[k]]) : real[k]]));
  return { cm, real, cu, pg, sin: recalcOper(Object.assign({}, base, real)).final,
    x: recalcOper(Object.assign({}, base, cu, { c_tot_pago: real.c_tot, c_temm_pago: real.c_temm, c_porta_pago: real.c_porta, paga: pg })) };
}
/* vista previa: cuánto se pagaría por puesto con una combinación (no guarda nada) */
async function previaMezcla(prod, nr = sinNR(), puestos = null) {
  const IDX = { original: idxOper(await cargar('operativos', 'original', true)), benber: idxOper(await cargar('operativos', 'benber', true)) };
  const tot = { supervisor: 0, gerente: 0, subdirector: 0 };
  for (const o of IDX[prod.tot].values()) { const c = cuotasOper(o, prod.tot, prod, IDX, nr), x = recalcOper(Object.assign(baseOper(o), c.con, { c_tot_pago: c.sinAp.c_tot, c_temm_pago: c.sinAp.c_temm, c_porta_pago: c.sinAp.c_porta, paga: (o.datos || {})['Apoyo Paga'] ?? null })); tot[o.nivel] += x.final; if (puestos) puestos.push({ o, x }); }
  return tot;
}
/* guarda la combinación y reescribe los dos sets de operativos (el de pago con la mezcla, el otro puro) */
async function aplicarMezclaOper(prod, nrPedido = null) {
  await totalesFrescos();
  const nr = nrPedido ?? sinNR();
  if (semCerrada()) throw new Error(`${SEM.semana} está en estado ${SEM.estado}: regrésala a previo para cambiar la cuota de pago.`);
  const t0 = Date.now(), pago = prod.tot;
  setEstado('Aplicando cuota de pago por producto...');
  const ROWS = { original: await cargar('operativos', 'original'), benber: await cargar('operativos', 'benber') };
  const IDX = { original: idxOper(ROWS.original), benber: idxOper(ROWS.benber) };
  const tot = JSON.parse(JSON.stringify(SEM.totales || {})); tot.cuotas = tot.cuotas || {};
  let sinPago = null, n = 0;
  for (const m of ['original', 'benber']) {
    const con = { supervisor: 0, gerente: 0, subdirector: 0 }, sin = { supervisor: 0, gerente: 0, subdirector: 0 }, upd = [];
    for (const o of ROWS[m]) {
      if (o.nivel === 'piso') continue;
      const c = cuotasOper(o, m, m === pago ? prod : null, IDX, nr), b = baseOper(o);
      sin[o.nivel] += recalcOper(Object.assign({}, b, c.sinAp)).final;
      const x = recalcOper(Object.assign({}, b, c.con, { c_tot_pago: c.sinAp.c_tot, c_temm_pago: c.sinAp.c_temm, c_porta_pago: c.sinAp.c_porta, paga: (o.datos || {})['Apoyo Paga'] ?? null })); con[o.nivel] += x.final;
      const d = o.datos || {}, fu = Object.fromEntries(Object.entries(PROD_OPER).map(([p, col]) => [col.replace(' Sem', ' Fuente'), c.fuente[p]]));
      if ((d['Sin NR'] === true) === nr && Object.entries(PROD_OPER).every(([p, col]) => Number(d[col] ?? 0) === c.con[CU_PROD[p]] && (d[col.replace(' Sem', ' Fuente')] || m) === c.fuente[p])
        && ['tot', 'temm', 'porta'].every(p => d[PROD_OPER[p].replace(' Sem', ' Sin Apoyo')] != null && Number(d[PROD_OPER[p].replace(' Sem', ' Sin Apoyo')]) === c.sinAp[CU_PROD[p]]) && x.final === Number(o.comision || 0)) continue;
      o.datos = Object.assign({}, d, fu, { 'Sin NR': nr, 'Cuota Total Sin Apoyo': c.sinAp.c_tot, 'Cuota Temm Sin Apoyo': c.sinAp.c_temm, 'Cuota Porta Sin Apoyo': c.sinAp.c_porta,
        '% Alcance Total Pago': x.a_tot_pago, '% Alcance Temm Pago': x.a_temm_pago, '% Alcance Porta Pago': x.a_porta_pago, 'Cuota Total Sem': x.c_tot, 'Cuota Temm Sem': x.c_temm, 'Cuota Porta Sem': x.c_porta, 'Cuota Pospago Sem': x.c_pos,
        '% Alcance Total': x.a_tot, '% Alcance Temm': x.a_temm, '% Alcance Porta': x.a_porta, '% Alcance Pospago': x.a_pos,
        'Gap Total': x.gap_tot, 'Gap Temm': x.gap_temm, 'Gap Porta': x.gap_porta, 'Gap Pospago': x.gap_pos,
        'Candado Comision': x.candado, 'Comision General': x.gen, 'Comision Temm': x.tem, 'Comision Porta': x.por, 'Comision Final': x.final });
      o.comision = x.final; upd.push(o);
    }
    setEstado(`Guardando ${CUOTAS[m]}: ${entero(upd.length)} puestos...`);
    await guardarLotes('com_operativos', upd); n += upd.length;
    tot.cuotas[m] = Object.assign({}, tot.cuotas[m] || {}, { operativos: con });
    if (m === pago) sinPago = sin;
  }
  Object.assign(tot, { operativos: tot.cuotas[pago].operativos, operativos_sin_apoyo: sinPago, cuota_oper_prod: prod, oper_sin_nr: nr, oper_con_nr: !nr });
  const { error } = await sb.from('com_semanas').update({ cuota_oper: pago, totales: tot }).eq('semana', SEM.semana);
  if (error) throw new Error(error.message);
  Object.assign(SEM, { cuota_oper: pago, totales: tot });
  const ds = DATOS; await elegirSemana(SEM.semana); DATOS = ds;
  setEstado(`Operativos se pagan con ${txtCuotaOper(prod)}${nr ? ', sin No resurtibles ni No operando sin venta' : ''}: ${dinero(Object.values(tot.operativos).reduce((a, v) => a + v, 0))} (${entero(n)} puestos actualizados en ${Math.round((Date.now() - t0) / 1000)} s).`);
}
const ORDEN_NIVEL = { subdirector: 0, gerente: 1, supervisor: 2 };
const CAMPO_CUOTA = { c_tot: 'cuota_total', c_temm: 'cuota_temm', c_porta: 'cuota_porta', c_pos: 'cuota_pospago' };
let AJ_OPER = {}, FILAS_OPER = [], FILTRO_OPER = { p: '', g: '', n: '' };
const pagoEsc = (a, esc) => { for (const [m, v] of esc) if (a >= m) return v; return 0; };
const alcOp = (n, c) => (c ? n / c : 0);
const ajOper = r => AJ_OPER[r.nivel + '|' + r.nombre] || null;
const sinApoyo = (d, p) => Number(d[`Cuota ${p} Sin Apoyo`] ?? d[`Cuota ${p} Sem Real`] ?? d[`Cuota ${p} Sem`] ?? 0);
const pagaTxt = (paga, nivel) => (paga === true ? 'Pagar' : paga === false ? 'Solo apoyo' : nivel === 'supervisor' ? 'Pagar' : 'Pagar (Porta solo apoyo)');

const SIN_ASIGNAR = '(Sin asignar en estructura)';   // tienda con altas que no viene en la estructura de la semana: puesto sin nombre
function calcOper(r) {
  const d = r.datos || {}, ap = ajOper(r) || {};
  const num = k => Number(d[k] || 0);
  const cu = (campo, col) => (ap[campo] != null ? Number(ap[campo]) : num(col));
  const x = { r, nivel: r.nivel, nombre: r.nombre || SIN_ASIGNAR, gerente: r.nivel === 'supervisor' ? (r.gerente || '') : '',
    alt_tot: num('Altas Totales'), no_tot: num('No Natural Total'), nat_tot: num('Altas Totales Naturales'), c_tot: cu('cuota_total', 'Cuota Total Sem'),
    alt_temm: num('Altas Temm'), no_temm: num('Temm No Natural'), nat_temm: num('Temm Natural'), c_temm: cu('cuota_temm', 'Cuota Temm Sem'),
    alt_porta: num('Altas Porta'), no_porta: num('Porta No Natural'), nat_porta: num('Porta Natural'), c_porta: cu('cuota_porta', 'Cuota Porta Sem'),
    alt_pos: num('Altas Pospago'), c_pos: cu('cuota_pospago', 'Cuota Pospago Sem'),
    c_tot_pago: sinApoyo(d, 'Total'), c_temm_pago: sinApoyo(d, 'Temm'), c_porta_pago: sinApoyo(d, 'Porta'),
    paga: ajOper(r) ? (ajOper(r).paga ?? null) : (d['Apoyo Paga'] ?? null) };
  return recalcOper(x);
}
function recalcOper(x) {
  x.a_tot = alcOp(x.nat_tot, x.c_tot); x.a_temm = alcOp(x.nat_temm, x.c_temm); x.a_porta = alcOp(x.nat_porta, x.c_porta); x.a_pos = alcOp(x.alt_pos, x.c_pos);
  x.gap_tot = x.nat_tot - x.c_tot; x.gap_temm = x.nat_temm - x.c_temm; x.gap_porta = x.nat_porta - x.c_porta; x.gap_pos = x.alt_pos - x.c_pos;
  x.candado = x.a_porta >= 0.8 && x.a_pos >= 0.8 ? 'Cumple Ambos' : x.a_porta >= 0.8 ? 'Cumple Porta' : x.a_pos >= 0.8 ? 'Cumple Pospago' : 'No Cumple';
  const e = ESC_OPER[x.nivel] || ESC_OPER.gerente;
  // apoyo "Pagar" (x.paga true): sus cuotas cuentan también para la comisión. "Solo apoyo" (false): solo liberan el candado y
  // Total, Temm y Porta se pagan con la cuota sin apoyo. Sin elegir (null): paga, salvo Porta en gerente/subdirector (Elías 2026-12-07)
  for (const p of ['tot', 'temm', 'porta']) {
    const paga = x.paga != null ? x.paga : !(x.nivel !== 'supervisor' && p === 'porta'), cs = x[`c_${p}_pago`];
    x[`a_${p}_pago`] = paga || cs == null ? x[`a_${p}`] : alcOp(x[`nat_${p}`], cs);
  }
  x.gen = pagoEsc(x.a_tot_pago, e.general); x.tem = pagoEsc(x.a_temm_pago, e.temm); x.por = pagoEsc(x.a_porta_pago, e.porta);
  x.final = x.candado === 'No Cumple' ? 0 : x.gen + x.tem + x.por;
  return x;
}
async function cargarOper() {
  const rows = (await cargar('operativos')).filter(f => f.nivel !== 'piso');
  const aj = await todo('com_ajustes_oper', '*', { semana: SEM.semana });
  AJ_OPER = Object.fromEntries(aj.map(a => [a.nivel + '|' + a.nombre, a]));
  const grupo = x => (x.nivel === 'gerente' ? x.nombre : x.gerente) || '';
  return rows.map(calcOper).sort((a, b) => (a.nivel === 'subdirector' ? 0 : 1) - (b.nivel === 'subdirector' ? 0 : 1) ||
    grupo(a).localeCompare(grupo(b), 'es') || ORDEN_NIVEL[a.nivel] - ORDEN_NIVEL[b.nivel] || String(a.nombre).localeCompare(String(b.nombre), 'es'));
}
function filtrarOper(rows, sinNombre) {
  const { p, g } = FILTRO_OPER, n = sinNombre ? '' : FILTRO_OPER.n;
  return rows.filter(x => {
    if (p && x.nivel !== p) return false;
    if (g && !((x.nivel === 'gerente' && x.nombre === g) || (x.nivel === 'supervisor' && x.gerente === g))) return false;
    if (n && x.nombre !== n) return false;
    return true;
  });
}
function estadoApoyoOper(x) {
  const a = ajOper(x.r);
  if (!a) return '';
  if (!a.aprobado) return 'Pendiente de aprobar';
  return !sinApoyos('oper') && new Date(a.aprobado_en || a.actualizado_en) <= fechaAplicado('oper') ? 'Aplicado' : 'Aprobado, falta aplicar';
}
const CLASE_APOYO_OPER = { 'Pendiente de aprobar': 'b-am', 'Aprobado, falta aplicar': 'b-az', 'Aplicado': 'b-ok' };

function resumenOperHTML() {
  const t = SEM.totales || {}, con = t.operativos || {}, sin = t.operativos_sin_apoyo || con;
  const suma = o => ['supervisor', 'gerente', 'subdirector'].reduce((a, k) => a + (Number(o[k]) || 0), 0);
  const fila = (txt, k) => `<tr><td>${txt}</td><td class="num">${dinero(sin[k] || 0)}</td><td class="num">${dinero((con[k] || 0) - (sin[k] || 0))}</td><td class="num"><b>${dinero(con[k] || 0)}</b></td></tr>`;
  const pend = Object.values(AJ_OPER).filter(a => !a.aprobado).length, porAplicar = FILAS_OPER.filter(x => estadoApoyoOper(x) === 'Aprobado, falta aplicar').length;
  return `<h3 style="margin-top:0">Resumen de pago de operativos · cuota ${esc(txtCuotaOper())}</h3>
    <div class="tablewrap" style="max-height:none"><table><thead><tr><th>Puesto</th><th>Original</th><th>Apoyos</th><th>Total a pagar</th></tr></thead><tbody>
    ${fila('Supervisores', 'supervisor')}${fila('Gerentes', 'gerente')}${fila('Subdirectores', 'subdirector')}
    <tr style="font-weight:700"><td>Total</td><td class="num">${dinero(suma(sin))}</td><td class="num">${dinero(suma(con) - suma(sin))}</td><td class="num">${dinero(suma(con))}</td></tr>
    </tbody></table></div>
    <p class="note">Montos de la última publicación (${fecha(SEM.publicado_en)} ${(SEM.publicado_en || '').slice(11, 16)}). Apoyos pendientes de aprobar: ${entero(pend)} · aprobados sin aplicar: ${entero(porAplicar)}.
      ${VISTA !== pagaCon('oper') ? `<b class="ambar">Estás viendo la cuota ${esc(CUOTAS[VISTA])}; el resumen es de la cuota con que se paga.</b>` : ''}</p>`;
}

const fmtOp = { pct: v => pct(v), n: v => entero(v), $: v => dinero(v), t: v => esc(v) };
function celdaOp(x, k, tipo, editable) {
  if (editable) return `<td class="num"><input type="number" min="0" step="1" data-c="${k}" value="${x[k]}" style="width:64px"${ajOper(x.r) && ajOper(x.r)[CAMPO_CUOTA[k]] != null ? ' class="manual" title="Cuota capturada a mano"' : ''}></td>`;
  return `<td class="${tipo === 't' ? '' : 'num'}" data-o="${k}">${fmtOp[tipo](x[k])}</td>`;
}
function filaOperHTML(x, i, admin) {
  if (!x.r.nombre) admin = false;      // sin nombre no se le puede capturar apoyo
  const est = estadoApoyoOper(x), a = ajOper(x.r);
  const acc = admin && a ? '<button class="mini" data-rev="1">Revisar</button>' : '';
  return `<tr data-i="${i}"><td>${esc(SEM.semana)}</td><td>${esc(x.nombre)}<div class="note" style="margin:0">${NIVEL_TXT[x.nivel]}</div></td><td>${esc(x.gerente)}</td>
    ${celdaOp(x, 'alt_tot', 'n')}${celdaOp(x, 'no_tot', 'n')}${celdaOp(x, 'nat_tot', 'n')}${celdaOp(x, 'c_tot', 'n', admin)}${celdaOp(x, 'a_tot', 'pct')}${celdaOp(x, 'gap_tot', 'n')}
    ${celdaOp(x, 'alt_temm', 'n')}${celdaOp(x, 'no_temm', 'n')}${celdaOp(x, 'nat_temm', 'n')}${celdaOp(x, 'c_temm', 'n', admin)}${celdaOp(x, 'a_temm', 'pct')}${celdaOp(x, 'gap_temm', 'n')}
    ${celdaOp(x, 'alt_porta', 'n')}${celdaOp(x, 'no_porta', 'n')}${celdaOp(x, 'nat_porta', 'n')}${celdaOp(x, 'c_porta', 'n', admin)}${celdaOp(x, 'a_porta', 'pct')}${celdaOp(x, 'gap_porta', 'n')}
    ${celdaOp(x, 'alt_pos', 'n')}${celdaOp(x, 'c_pos', 'n', admin)}${celdaOp(x, 'a_pos', 'pct')}${celdaOp(x, 'gap_pos', 'n')}
    <td data-o="candado"><span class="badge ${x.candado === 'No Cumple' ? 'b-no' : 'b-ok'}">${esc(x.candado)}</span></td>
    ${celdaOp(x, 'gen', '$')}${celdaOp(x, 'tem', '$')}${celdaOp(x, 'por', '$')}<td class="num" data-o="final"><b>${dinero(x.final)}</b></td>
    <td>${est ? `<span class="badge ${CLASE_APOYO_OPER[est]}">${est}</span><div class="note" style="margin:2px 0 0">${esc((a && a.nota) || '')}</div>` : ''}${a ? `<div class="note" style="margin:2px 0 0">${pagaTxt(a.paga ?? null, x.nivel)}</div>` : ''}</td><td style="white-space:nowrap">${acc}</td></tr>`;
}
let ORDEN_OP = { k: null, dir: 1 };
const GRUPOS_OPER = [...Array(3).fill(''), ...Array(6).fill('tot'), ...Array(6).fill('temm'), ...Array(6).fill('porta'), ...Array(4).fill('pos'), '', ...Array(4).fill('com'), '', ''];
function encOper() {
  const th = (k, t, extra = '') => `<th${extra}${k ? ` data-k="${k}" style="cursor:pointer"` : ''}>${t}${k && ORDEN_OP.k === k ? (ORDEN_OP.dir === 1 ? ' ▲' : ' ▼') : ''}</th>`;
  const grupo = s => ['alt', 'no', 'nat', 'c', 'a', 'gap'].map((p, i) => th(`${p}_${s}`, ['Altas', 'No natural', 'Natural', 'Cuota', '% Alcance', 'Gap'][i])).join('');
  return `<tr>${th('', 'Semana', ' rowspan="2"')}${th('nombre', 'Nombre', ' rowspan="2"')}${th('gerente', 'Gerente', ' rowspan="2"')}
    <th colspan="6">Total</th><th colspan="6">Temm</th><th colspan="6">Porta</th><th colspan="4">Pospago</th>
    ${th('candado', 'Candado', ' rowspan="2"')}${th('gen', 'Com. General', ' rowspan="2"')}${th('tem', 'Com. Temm', ' rowspan="2"')}${th('por', 'Com. Porta', ' rowspan="2"')}${th('final', 'Com. Final', ' rowspan="2"')}${th('apoyo', 'Apoyo', ' rowspan="2"')}<th rowspan="2"></th></tr>
    <tr>${grupo('tot')}${grupo('temm')}${grupo('porta')}${th('alt_pos', 'Altas')}${th('c_pos', 'Cuota')}${th('a_pos', '% Alcance')}${th('gap_pos', 'Gap')}</tr>`;
}
function ordenarOper(lista) {
  const { k, dir } = ORDEN_OP;
  if (!k) return lista;
  const val = x => (k === 'apoyo' ? estadoApoyoOper(x) : x[k]);
  return lista.slice().sort((a, b) => { const x = val(a), y = val(b);
    return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'es')) * dir; });
}

async function pOperativos() {
  FILAS_OPER = await cargarOper();
  const admin = es('admin') && !semCerrada();
  const d = document.createElement('div');
  const gerentes = [...new Set(FILAS_OPER.filter(x => x.nivel === 'gerente').map(x => x.nombre))].sort((a, b) => a.localeCompare(b, 'es'));
  const opts = (lista, sel) => lista.map(v => `<option${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
  const nombres = () => [...new Set(filtrarOper(FILAS_OPER, true).map(x => x.nombre))].sort((a, b) => a.localeCompare(b, 'es'));
  d.innerHTML = `
    <div class="toolbar">
      <select id="fPuesto"><option value="">Puesto: todos</option>${Object.entries(NIVEL_TXT).map(([k, v]) => `<option value="${k}"${FILTRO_OPER.p === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
      <select id="fGer"><option value="">Gerente: todos</option>${opts(gerentes, FILTRO_OPER.g)}</select>
      <select id="fNom"><option value="">Nombre: todos</option></select>
      <button id="opXls">Descargar desglose</button><span class="info" id="opInfo"></span></div>
    <p class="note">${admin ? 'Cambia la cuota en la celda y el alcance, el candado y la comisión se recalculan al momento. Al salir de la celda se guarda como apoyo (pide el motivo) y se aprueba en Apoyos, donde se elige si paga o solo apoya.' : 'Desglose de operativos con la cuota elegida.'} Un apoyo solo cambia ese puesto: no pasa a su gerente.</p>
    <div class="tablewrap alta"><table id="tOper"><thead>${encOper()}</thead><tbody></tbody></table></div>`;
  const tb = d.querySelector('#tOper tbody');
  const pintar = () => {
    const fn = d.querySelector('#fNom'), sel = FILTRO_OPER.n;
    const ns = nombres();
    if (sel && !ns.includes(sel)) FILTRO_OPER.n = '';
    fn.innerHTML = `<option value="">Nombre: todos</option>${opts(ns, FILTRO_OPER.n)}`;
    const vista = ordenarOper(filtrarOper(FILAS_OPER));
    d.querySelector('#tOper thead').innerHTML = encOper();
    tb.innerHTML = vista.map(x => filaOperHTML(x, FILAS_OPER.indexOf(x), admin)).join('');
    d.querySelector('#opInfo').textContent = `${entero(vista.length)} puestos · ${dinero(vista.reduce((a, x) => a + x.final, 0))}`;
    estilarTabla(d.querySelector('#tOper'), { fijas: 2, grupos: GRUPOS_OPER });
  };
  d.querySelector('#fPuesto').onchange = e => { FILTRO_OPER.p = e.target.value; pintar(); };
  d.querySelector('#fGer').onchange = e => { FILTRO_OPER.g = e.target.value; pintar(); };
  d.querySelector('#fNom').onchange = e => { FILTRO_OPER.n = e.target.value; pintar(); };
  d.querySelector('#opXls').onclick = () => descargarDesgloseOper(ordenarOper(filtrarOper(FILAS_OPER)));
  d.querySelector('#tOper thead').onclick = e => { const th = e.target.closest('th[data-k]'); if (!th) return;
    ORDEN_OP = ORDEN_OP.k === th.dataset.k ? { k: th.dataset.k, dir: -ORDEN_OP.dir } : { k: th.dataset.k, dir: 1 }; pintar(); };
  tb.addEventListener('input', e => {
    const inp = e.target.closest('input[data-c]'); if (!inp) return;
    const tr = inp.closest('tr'), x = FILAS_OPER[+tr.dataset.i];
    x[inp.dataset.c] = inp.value === '' ? 0 : Number(inp.value);
    recalcOper(x);
    tr.querySelectorAll('[data-o]').forEach(td => {
      const k = td.dataset.o;
      if (k === 'candado') td.innerHTML = `<span class="badge ${x.candado === 'No Cumple' ? 'b-no' : 'b-ok'}">${esc(x.candado)}</span>`;
      else if (k === 'final') td.innerHTML = `<b>${dinero(x.final)}</b>`;
      else td.textContent = (k.startsWith('a_') ? pct(x[k]) : ['gen', 'tem', 'por'].includes(k) ? dinero(x[k]) : entero(x[k]));
    });
  });
  tb.addEventListener('change', async e => {
    const inp = e.target.closest('input[data-c]'); if (!inp) return;
    const x = FILAS_OPER[+inp.closest('tr').dataset.i], campo = CAMPO_CUOTA[inp.dataset.c];
    const prev = ajOper(x.r) || {};
    const nota = prev.nota || prompt(`Motivo del apoyo de cuota para ${x.nombre} (${NIVEL_TXT[x.nivel]}):`, '');
    if (!nota) { FILAS_OPER[+inp.closest('tr').dataset.i] = calcOper(x.r); pintar(); return setEstado('Apoyo no guardado: falta el motivo', true); }
    const fila = { semana: SEM.semana, nivel: x.nivel, nombre: x.nombre, cuota_total: prev.cuota_total ?? null, cuota_temm: prev.cuota_temm ?? null,
      cuota_porta: prev.cuota_porta ?? null, cuota_pospago: prev.cuota_pospago ?? null, nota, usuario: YO.nombre || '',
      aprobado: false, aprobado_por: null, aprobado_en: null, actualizado_en: new Date().toISOString() };
    fila.paga = prev.paga ?? null;      // Pagar / Solo apoyo se elige al aprobar, en Apoyos
    fila[campo] = inp.value === '' ? null : Number(inp.value);
    let { error } = await sb.from('com_ajustes_oper').upsert(fila, { onConflict: 'semana,nivel,nombre' });
    if (error && /paga/.test(error.message)) { delete fila.paga; ({ error } = await sb.from('com_ajustes_oper').upsert(fila, { onConflict: 'semana,nivel,nombre' }));
      if (!error) setEstado('Apoyo guardado sin Pagar/Solo apoyo: falta la columna paga en Supabase (supabase_com_v15.sql).', true); }
    if (error) return setEstado(error.message, true);
    AJ_OPER[x.nivel + '|' + x.nombre] = fila;
    FILAS_OPER[+inp.closest('tr').dataset.i] = calcOper(x.r); pintar();
    setEstado(`Apoyo de ${x.nombre} guardado: falta aprobarlo en Apoyos.`); contarApoyos().catch(() => {});
  });
  tb.addEventListener('click', e => { if (e.target.closest('button[data-rev]')) abrirTab('apO'); });
  pintar();
  return d;
}

const COLS_DESG_OPER = ['Semana', 'Puesto', 'Nombre', 'Gerente', 'Altas Totales', 'No Natural Total', 'Natural Total', 'Cuota Total', '% Alcance Total', 'Gap Total',
  'Altas Temm', 'No Natural Temm', 'Natural Temm', 'Cuota Temm', '% Alcance Temm', 'Gap Temm', 'Altas Porta', 'No Natural Porta', 'Natural Porta', 'Cuota Porta',
  '% Alcance Porta', 'Gap Porta', 'Altas Pospago', 'Cuota Pospago', '% Alcance Pospago', 'Gap Pospago', 'Candado Comision', 'Comision General', 'Comision Temm',
  'Comision Porta', 'Comision Final', 'Apoyo'];
function filaExcelOper(x) {
  return { 'Semana': SEM.semana, 'Puesto': NIVEL_TXT[x.nivel], 'Nombre': x.nombre, 'Gerente': x.gerente, 'Altas Totales': x.alt_tot, 'No Natural Total': x.no_tot,
    'Natural Total': x.nat_tot, 'Cuota Total': x.c_tot, '% Alcance Total': x.a_tot, 'Gap Total': x.gap_tot, 'Altas Temm': x.alt_temm, 'No Natural Temm': x.no_temm,
    'Natural Temm': x.nat_temm, 'Cuota Temm': x.c_temm, '% Alcance Temm': x.a_temm, 'Gap Temm': x.gap_temm, 'Altas Porta': x.alt_porta, 'No Natural Porta': x.no_porta,
    'Natural Porta': x.nat_porta, 'Cuota Porta': x.c_porta, '% Alcance Porta': x.a_porta, 'Gap Porta': x.gap_porta, 'Altas Pospago': x.alt_pos, 'Cuota Pospago': x.c_pos,
    '% Alcance Pospago': x.a_pos, 'Gap Pospago': x.gap_pos, 'Candado Comision': x.candado, 'Comision General': x.gen, 'Comision Temm': x.tem, 'Comision Porta': x.por,
    'Comision Final': x.final, 'Apoyo': estadoApoyoOper(x) };
}
function descargarDesgloseOper(filas) {
  const ws = hojaXls(COLS_DESG_OPER, filas.map(filaExcelOper), { fh: 2, ft: 1, totales: ['Comision General', 'Comision Temm', 'Comision Porta', 'Comision Final'], anchos: { Nombre: 34, Gerente: 32 } });
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Desglose operativos');
  XLSX.writeFile(wb, `Desglose operativos - Sem ${numSem()} (${SEM.rango}) - ${modoArchivo()}${sufCuota()}.xlsx`);
}

/* archivo de operativos: Desglose Supervisor / Gerente / Subdirector + Resumen de pago (lo PUBLICADO, sin apoyos en captura) */
async function descargarOperCompleto() {
  setEstado('Armando archivo...');
  const rows = (await cargar('operativos')).filter(f => f.nivel !== 'piso');
  const guarda = AJ_OPER; AJ_OPER = {};
  const xs = rows.map(calcOper); AJ_OPER = guarda;
  const tot = ['Comision General', 'Comision Temm', 'Comision Porta', 'Comision Final'];
  const cols = COLS_DESG_OPER.filter(c => c !== 'Apoyo');
  const wb = XLSX.utils.book_new();
  [['supervisor', 'Desglose Supervisor'], ['gerente', 'Desglose Gerente'], ['subdirector', 'Desglose Subdirector']].forEach(([n, hoja]) => {
    const f = xs.filter(x => x.nivel === n).sort((a, b) => String(a.gerente).localeCompare(String(b.gerente), 'es') || String(a.nombre).localeCompare(String(b.nombre), 'es')).map(filaExcelOper);
    XLSX.utils.book_append_sheet(wb, hojaXls(cols, f, { fh: 2, ft: 1, totales: tot, anchos: { Nombre: 36, Gerente: 32 } }), hoja);
  });
  const pago = xs.filter(x => x.final > 0).sort((a, b) => ORDEN_NIVEL[a.nivel] - ORDEN_NIVEL[b.nivel] || b.final - a.final)
    .map(x => ({ Puesto: NIVEL_TXT[x.nivel], Nombre: x.nombre, Gerente: x.gerente, 'Candado Comision': x.candado, 'Comision General': x.gen, 'Comision Temm': x.tem, 'Comision Porta': x.por, 'Comision Final': x.final }));
  XLSX.utils.book_append_sheet(wb, hojaXls(['Puesto', 'Nombre', 'Gerente', 'Candado Comision', ...tot], pago, { fh: 2, ft: 1, totales: tot, anchos: { Nombre: 36, Gerente: 32 } }), 'Resumen de pago');
  wb.Workbook = { WBProps: {} };
  XLSX.writeFile(wb, `Comisiones Operativos - Sem ${numSem()} (${SEM.rango}) - ${modoArchivo()}${sufCuota()}.xlsx`);
  setEstado('');
}
/* interruptor por semana: tiendas No resurtible / No operando sin venta cuentan o no cuentan para operativos */
async function pintarNR(caja, admin) {
  const nr = sinNR(), T = { 'NO RESURTIBLE': 'No resurtible', 'NO OPERANDO': 'No operando' };
  const rows = await cargar('operativos', pagaCon('oper'), true), ti = (await cargar('tiendas', pagaCon('oper'), true)).filter(t => (t.datos || {}).TipoTienda);
  caja.innerHTML = '<h3>Tiendas No resurtibles y No operando</h3>';
  if (!rows.some(r => (r.datos || {})['Cuota Total Sem Real Sin NR'] != null)) {
    caja.innerHTML += '<p class="note">Esta semana se publicó antes de este cambio. Para poder quitarlas hay que volver a calcularla con "Calcular semana".</p>'; return;
  }
  const n = (t, k) => numA((t.datos || {})[k]), fuera = ti.filter(t => t.datos.SinVentaNR), con = ti.filter(t => !t.datos.SinVentaNR);
  const suma = (l, k) => l.reduce((a, t) => a + n(t, k), 0);
  const prod = mezclaOper(), hoy = [], otro = [];
  const a = await previaMezcla(prod, nr, hoy), b = await previaMezcla(prod, !nr, otro);
  const s = o => Object.values(o).reduce((x, v) => x + v, 0);
  const cambios = otro.map((y, i) => ({ y, antes: hoy[i].x.final })).filter(c => c.y.x.final !== c.antes);
  const div = document.createElement('div');
  div.innerHTML = `<div class="toolbar"><span class="badge ${nr ? 'b-ok' : 'b-gr'}">${nr ? 'Las que no vendieron NO cuentan' : 'Cuentan todas'}</span>
      ${admin ? `<button id="cambiaNR" class="${nr ? '' : 'pri'}">${nr ? 'Volver a contarlas' : 'Quitar las que no vendieron'}</button>` : ''}</div>
    <p class="note">${entero(fuera.length)} tiendas sin venta en la semana (cuota Total ${entero(suma(fuera, 'TotalCuotaReal'))}) ${nr ? 'están fuera de' : 'cuentan en'} la cuota de supervisores, gerentes y subdirectores. ${entero(con.length)} sí vendieron: se quedan con sus altas y su cuota.
      ${nr ? 'Si vuelven a contar' : 'Si se quitan'}, el pago de operativos pasa de ${dinero(s(a))} a <b>${dinero(s(b))}</b>${cambios.length ? `: ${cambios.map(c => `${esc(c.y.o.nombre || SIN_ASIGNAR)} ${dinero(c.antes)} → ${dinero(c.y.x.final)}`).join(', ')}` : ' (a nadie le cambia la comisión)'}. Una cuota capturada como apoyo se respeta. Promotores no cambia.</p>
    <details><summary>Ver las ${entero(ti.length)} tiendas</summary></details>`;
  div.querySelector('details').appendChild(tabla({
    filas: ti.map(t => ({ idpdv: t.idpdv, tienda: t.tienda, cadena: t.cadena, gerente: t.gerente, supervisor: t.supervisor, tipo: T[t.datos.TipoTienda] || t.datos.TipoTienda,
      altas: n(t, 'AltasTotales'), cuota: n(t, 'TotalCuotaReal'), temm: n(t, 'TemmCuotaReal'), porta: n(t, 'PortaCuotaReal'),
      que: t.datos.SinVentaNR ? (nr ? 'No cuenta' : 'Sin venta: se puede quitar') : t.datos.TipoTienda === 'NO OPERANDO' ? 'Sí cuenta: ya vende, cambiar a operando' : 'Sí cuenta: tuvo venta' })),
    filtros: ['tipo', 'que', 'gerente'], exportar: 'No resurtibles y no operando',
    cols: [{ k: 'idpdv', t: 'IDPDV' }, { k: 'tienda', t: 'Tienda' }, { k: 'cadena', t: 'Cadena' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' }, { k: 'tipo', t: 'Marca' },
      { k: 'altas', t: 'Altas', tipo: 'n' }, { k: 'cuota', t: 'Cuota Total', tipo: 'n' }, { k: 'temm', t: 'Cuota Temm', tipo: 'n' }, { k: 'porta', t: 'Cuota Porta', tipo: 'n' }, { k: 'que', t: 'En operativos' }] }));
  caja.appendChild(div);
  if (admin) div.querySelector('#cambiaNR').onclick = async () => {
    if (!confirm(`${nr ? '¿Volver a contar' : '¿Quitar de operativos'} ${entero(fuera.length)} tiendas sin venta en ${SEM.semana}? El pago de operativos pasa de ${dinero(s(a))} a ${dinero(s(b))}.`)) return;
    try { await aplicarMezclaOper(mezclaOper(), !nr); abrirTab(activa); } catch (e) { setEstado(e.message, true); }
  };
}
async function pResumenOper() {
  FILAS_OPER = await cargarOper();
  const t = SEM.totales || {}, cs = t.cuotas || {}, admin = es('admin') && !semCerrada();
  const op = m => (cs[m] || {}).operativos || {};
  const suma = o => ['supervisor', 'gerente', 'subdirector'].reduce((a, k) => a + (Number(o[k]) || 0), 0);
  const marca = m => (pagaCon('oper') === m ? ' ← paga' : '');
  const fila = (txt, k) => `<tr><td>${txt}</td><td class="num">${dinero(op('original')[k] || 0)}</td><td class="num">${dinero(op('benber')[k] || 0)}</td></tr>`;
  const d = document.createElement('div');
  d.innerHTML = resumenOperHTML() + `
    <div id="cajaNR"></div>
    <h3>Operativos con cada cuota</h3>
    <div class="tablewrap" style="max-height:none"><table><thead><tr><th>Puesto</th><th>${CUOTAS.original}${marca('original')}</th><th>${CUOTAS.benber}${marca('benber')}</th></tr></thead><tbody>
      ${fila('Supervisores', 'supervisor')}${fila('Gerentes', 'gerente')}${fila('Subdirectores', 'subdirector')}
      <tr style="font-weight:700"><td>Total</td><td class="num">${dinero(suma(op('original')))}</td><td class="num">${dinero(suma(op('benber')))}</td></tr>
    </tbody></table></div>
    <h3>Cuota de pago y apoyos</h3>
    <p class="note">Operativos se pagan con <b>${esc(txtCuotaOper())}</b>.</p><div id="irRevisar"></div>
    ${admin ? `<div class="toolbar" style="margin-top:10px">
      <span class="grow"></span>
      <input id="semCalcO" placeholder="26-S47" title="Semana a calcular" style="width:90px"><button id="calcO">Calcular semana</button></div>` : ''}
    <p class="note">Para ver otra semana ya calculada, elígela en "Semana" arriba. "Calcular semana" la calcula con las dos cuotas y la deja en el portal (la hace el trabajador del PC).</p>`;
  const dl = document.createElement('div'); dl.className = 'toolbar';
  dl.innerHTML = '<button class="pri" id="dlOperComp">Descargar archivo completo (4 pestañas)</button>';
  d.appendChild(dl);
  dl.querySelector('#dlOperComp').onclick = () => descargarOperCompleto().catch(x => setEstado(x.message, true));
  pintarNR(d.querySelector('#cajaNR'), admin).catch(e => { d.querySelector('#cajaNR').innerHTML = `<p class="note mal">${esc(e.message)}</p>`; });
  if (admin) {
    d.querySelector('#calcO').onclick = () => {
      const s = d.querySelector('#semCalcO').value.trim().toUpperCase();
      if (!s) return setEstado('Escribe la semana a calcular, por ejemplo 26-S47', true);
      pedirTrabajo('publicar', s);
    };
  }
  avisoApoyos(d.querySelector('#irRevisar'), 'oper');
  return d;
}

async function pLayoutOper() {
  FILAS_OPER = await cargarOper();      // para el resumen (pendientes / aprobados); el layout sale de lo PUBLICADO, que es lo que se paga
  const filas = (await cargar('operativos')).filter(f => f.nivel !== 'piso' && (f.comision || 0) > 0).map(f => {
    const d = f.datos || {};
    return { nombre: f.nombre, puesto: NIVEL_TXT[f.nivel], gerente: f.nivel === 'supervisor' ? (f.gerente || '') : '', candado: d['Candado Comision'] || '',
      total_alc: d['Comision General'] || 0, temm: d['Comision Temm'] || 0, porta: d['Comision Porta'] || 0, total: f.comision || 0 };
  }).sort((a, b) => b.total - a.total);
  const d = document.createElement('div');
  d.appendChild(tabla({ filas, filtros: ['puesto', 'gerente'], exportar: 'Layout operativos',
    nota: 'Solo los operativos que sí comisionan, según lo publicado con la cuota elegida. Un apoyo cuenta aquí hasta que se aprueba y se aplica.',
    cols: [{ k: 'nombre', t: 'Nombre' }, { k: 'puesto', t: 'Puesto' }, { k: 'gerente', t: 'Gerente' }, { k: 'candado', t: 'Candado' }, { k: 'total_alc', t: 'Comisión alcance Total', tipo: '$' },
      { k: 'temm', t: 'Comisión alcance Temm', tipo: '$' }, { k: 'porta', t: 'Comisión alcance Porta', tipo: '$' }, { k: 'total', t: 'Comisión total', tipo: '$' }] }));
  return d;
}


/* ---------- Apoyos por revisar (Elías 2026-12-21) ----------
   Una sola lista por sección: qué cambia, cuánto cobra hoy y cuánto cobraría. Aprobar guarda y aplica al pago en el mismo clic.
   Usa el mismo cálculo que aplicarApoyosRapido (operCon / comisionDN) con la cuota con la que se paga. */
const CAMPOS_AP = {
  oper: { cuota_total: 'Cuota Total', cuota_temm: 'Cuota Temm', cuota_porta: 'Cuota Porta', cuota_pospago: 'Cuota Pospago' },
  prom: { altas_nat: 'Naturales', cuota_total: 'Cuota Total', temm_nat: 'Naturales Temm', cuota_temm: 'Cuota Temm' },
};
const TAB_APOYOS = { oper: 'apO', prom: 'apP' }, TABLA_AP = { oper: 'com_ajustes_oper', prom: 'com_ajustes' };
let PEND_AP = { oper: 0, prom: 0 }, AP_OCUPADO = false;
const AP_SEL = new Map();      // lo elegido en pantalla y todavía sin guardar: "sección|semana|clave" -> { paga, quita:Set }
const distinto = (a, b) => Math.abs(numA(a) - numA(b)) > 0.005;

async function contarApoyos() {
  if (!SEM || !es('admin', 'direccion')) return;
  const s = SEM.semana, n = {};
  for (const amb of ['oper', 'prom']) {
    const { count, error } = await sb.from(TABLA_AP[amb]).select('semana', { count: 'exact', head: true }).eq('semana', s).eq('aprobado', false);
    n[amb] = error ? 0 : count || 0;
  }
  if (SEM.semana === s) { PEND_AP = n; pintarTabs(); }
}
/* todo lo que se necesita para valuar apoyos de una sección, con lo publicado en la cuota de pago */
async function ctxApoyos(amb, prodSel = null) {      // prodSel: cuota por producto elegida y todavía sin guardar
  const m = amb === 'oper' && prodSel ? prodSel.tot : pagaCon(amb), aj = await todo(TABLA_AP[amb], '*', { semana: SEM.semana });
  let c;
  if (amb === 'oper') {
    const IDX = { original: idxOper(await cargar('operativos', 'original', true)), benber: idxOper(await cargar('operativos', 'benber', true)) }, prod = prodSel || mezclaOper(), F = IDX[m], P = IDX[pagaCon('oper')];      // P = lo publicado que se paga hoy
    const cal = (k, a) => operCon(F.get(k), m, prod, IDX, a);
    c = { clave: a => a.nivel + '|' + a.nombre, claves: [...F.keys()], existe: k => F.has(k), calc: cal, hoy: k => numA((P.get(k) || {}).comision), con: (k, a) => cal(k, a).x.final,
      real: k => { const r = cal(k, null).real; return Object.fromEntries(Object.entries(CAMPO_CUOTA).map(([x, campo]) => [campo, r[x]])); },
      alcance: (k, a) => { const x = cal(k, a).x; return `Total ${pct(x.a_tot)} · Temm ${pct(x.a_temm)} · Porta ${pct(x.a_porta)} · Pospago ${pct(x.a_pos)} · candado ${x.candado === 'No Cumple' ? 'cerrado' : 'abierto'}`; },
      titulo: k => [k.split('|')[1], NIVEL_TXT[k.split('|')[0]]], totalHoy: [...P.values()].reduce((s, o) => s + numA(o.comision), 0) };
  } else {
    const esq = (SEM.totales || {}).esquema;
    if (!esq) throw new Error('Esta semana no tiene el esquema de comisiones publicado; hay que republicarla una vez desde el PC.');
    const F = new Map((await cargar('tiendas', m, true)).map(t => [String(t.idpdv), t]));
    const claves = [...new Set([...aj.map(a => String(a.idpdv)), ...[...F].filter(([, t]) => (t.datos || {}).AjusteManual).map(([k]) => k)])].filter(k => F.has(k));
    let li = [];
    if (DATOS['lineas|' + m]) li = await DATOS['lineas|' + m];
    else if (claves.length) for (let i = 0; ; i += 1000) {      // solo las ventas de esas tiendas (la semana completa pesa 20 MB)
      const { data, error } = await sb.from('com_lineas').select('id,idpdv,cadena,producto,estatus,monto,pvp,comision').eq('semana', SEM.semana).eq('cuota', m).in('idpdv', claves.map(Number)).order('id').range(i, i + 999);
      if (error) throw new Error(error.message);
      li.push(...data); if (data.length < 1000) break;
    }
    const L = new Map(claves.map(k => [k, []])); li.forEach(l => { const x = L.get(String(l.idpdv)); if (x) x.push(l); });
    const real = k => { const d = F.get(k).datos || {}; return { altas_nat: numA(d.TotalNatReal ?? d.TotalNat), cuota_total: numA(d.TotalCuotaReal ?? d.TotalCuota), temm_nat: numA(d.TemmNatReal ?? d.TemmNat), cuota_temm: numA(d.TemmCuotaReal ?? d.TemmCuota) }; };
    const alc = (k, a) => { const r = real(k), v = q => (a && a[q] != null ? Number(a[q]) : r[q]); return { nat: v('altas_nat'), cuota: v('cuota_total'), natTemm: v('temm_nat'), cuotaTemm: v('cuota_temm') }; };
    c = { clave: a => String(a.idpdv), claves, existe: k => F.has(k), hoy: k => L.get(k).reduce((s, l) => s + numA(l.comision), 0), con: (k, a) => { const x = alc(k, a); return L.get(k).reduce((s, l) => s + comisionDN(l, x, esq).total, 0); },
      real, alcance: (k, a) => { const x = alc(k, a); return `Total ${pct(x.cuota ? x.nat / x.cuota : 0)} · Temm ${pct(x.cuotaTemm ? x.natTemm / x.cuotaTemm : 0)}`; },
      titulo: k => [F.get(k).tienda, `${k} · ${F.get(k).supervisor || ''}`], totalHoy: numA((SEM.totales || {}).comision_promotores) };
  }
  c.aj = aj; c.aprobados = () => new Map(aj.filter(a => a.aprobado).map(a => [c.clave(a), a]));
  c.cambian = ap => c.claves.filter(k => distinto(c.con(k, ap.get(k)), c.hoy(k)));
  c.total = (ap, solo = c.claves) => c.totalHoy + solo.reduce((s, k) => s + c.con(k, ap.get(k)) - c.hoy(k), 0);
  return c;
}
const claveSel = (amb, k) => `${amb}|${SEM.semana}|${k}`;
/* un renglón de la lista: el apoyo guardado + lo que se eligió en pantalla, y cuánto pagaría */
function evaluarApoyo(c, amb, a) {
  const k = c.clave(a), sel = AP_SEL.get(claveSel(amb, k)) || { paga: a.paga ?? null, quita: new Set() };
  const ap = Object.assign({}, a, amb === 'oper' ? { paga: sel.paga } : {});
  sel.quita.forEach(f => { ap[f] = null; });
  const campos = Object.keys(CAMPOS_AP[amb]).filter(f => a[f] != null), vivos = campos.filter(f => ap[f] != null);
  const x = { a, k, ap, sel, campos, vivos, existe: c.existe(k), nombre: a.nombre || k, cambio: sel.quita.size > 0 || (amb === 'oper' && sel.paga !== (a.paga ?? null)) };
  const listo = !sinApoyos(amb) && new Date(a.aprobado_en || a.actualizado_en) <= fechaAplicado(amb);
  x.estado = !a.aprobado ? 'Pendiente de aprobar' : listo ? 'Aplicado' : 'Aprobado, falta aplicar';
  if (!x.existe) return x;
  x.nombre = c.titulo(k)[0]; x.real = c.real(k); x.hoy = c.hoy(k); x.cob = c.con(k, ap); x.sin = c.con(k, null);
  x.resta = vivos.map(f => [f, c.con(k, Object.assign({}, ap, { [f]: null }))]).filter(([, v]) => v > x.cob + 0.005).sort((p, q) => q[1] - p[1]);   // valores que le bajan el pago
  return x;
}
async function decidirApoyos(amb, filas, accion) {
  if (AP_OCUPADO) return;
  AP_OCUPADO = true; document.querySelectorAll('#panels button').forEach(b => { b.disabled = true; });
  let guardado = false, fin = '', err = false;
  try {
    setEstado('Revisando que nada haya cambiado...');
    await totalesFrescos();
    if (semCerrada()) throw new Error(`${SEM.semana} está en estado ${SEM.estado}: regrésala a previo para mover apoyos.`);
    const { data: cola, error: e0 } = await sb.from('com_trabajos').select('id').eq('semana', SEM.semana).in('estado', ['pendiente', 'en_proceso']);
    if (e0) throw new Error(e0.message);
    if (cola.length) throw new Error(`El PC está calculando ${SEM.semana}. Espera a que termine y vuelve a intentarlo.`);
    const c = await ctxApoyos(amb), ap = c.aprobados(), mios = new Set(filas.map(x => x.k));
    for (const x of filas) {
      const v = c.aj.find(a => c.clave(a) === x.k);
      if (!v || v.actualizado_en !== x.a.actualizado_en || !!v.aprobado !== !!x.a.aprobado) throw new Error(`El apoyo de ${x.nombre} cambió mientras lo revisabas. Ya se muestra el actual.`);
      if (accion === 'quitar') ap.delete(x.k); else ap.set(x.k, x.ap);
    }
    const antes = c.totalHoy, despues = c.total(ap), otros = c.cambian(ap).filter(k => !mios.has(k));
    const quien = filas.length === 1 ? filas[0].nombre : `${entero(filas.length)} apoyos`;
    if (accion === 'quitar' || otros.length || filas.length > 1 || despues < antes - 0.005) {
      const pregunta = accion === 'quitar' ? `¿${filas[0].a.aprobado ? 'Quitar' : 'Rechazar'} el apoyo de ${quien}? Se borra; para volver a ponerlo hay que capturarlo otra vez.` : `¿Aprobar ${quien} y aplicar al pago?`;
      const mas = otros.length ? `\n\nTambién cambia el pago de ${entero(otros.length)} más, por apoyos sin aprobar o movimientos sin aplicar:\n${otros.slice(0, 8).map(k => `${c.titulo(k)[0]}: ${dinero(c.hoy(k))} → ${dinero(c.con(k, ap.get(k)))}`).join('\n')}${otros.length > 8 ? '\n...' : ''}` : '';
      if (!confirm(`${pregunta}\n\nPago de ${amb === 'oper' ? 'operativos' : 'promotores'}: ${dinero(antes)} → ${dinero(despues)}${mas}`)) { fin = 'Sin cambios.'; return; }
    }
    setEstado('Guardando...');
    for (const x of filas) {
      const t = sb.from(TABLA_AP[amb]), ahora = new Date().toISOString();
      const cambio = Object.assign({ aprobado: true, aprobado_por: YO.nombre || '', aprobado_en: ahora, actualizado_en: ahora }, amb === 'oper' ? { paga: x.ap.paga } : {}, Object.fromEntries([...x.sel.quita].map(f => [f, null])));
      let q = (accion === 'quitar' ? t.delete() : t.update(cambio)).eq('semana', SEM.semana);
      q = amb === 'oper' ? q.eq('nivel', x.a.nivel).eq('nombre', x.a.nombre) : q.eq('idpdv', x.a.idpdv);
      const { data, error } = await (x.a.actualizado_en ? q.eq('actualizado_en', x.a.actualizado_en) : q).select('semana');
      if (error) throw new Error(error.message);
      if (!data || data.length !== 1) throw new Error(`No se guardó el apoyo de ${x.nombre}: alguien lo cambió o tu usuario no tiene permiso.`);
      guardado = true; AP_SEL.delete(claveSel(amb, x.k));
    }
    await aplicarApoyosRapido(true, amb, true);
    fin = `${accion === 'quitar' ? 'Apoyo quitado' : filas.length > 1 ? 'Apoyos aprobados y aplicados' : 'Aprobado y aplicado'}: ${quien}. ${amb === 'oper' ? 'Operativos' : 'Promotores'}: ${dinero(antes)} → ${dinero(despues)}.`;
  } catch (e) {
    DATOS = {}; err = true;      // lo que está en memoria pudo quedar a medias: se vuelve a bajar
    fin = guardado ? `Se guardó, pero no terminó de aplicarse al pago: ${e.message}. Usa "Poner al día el pago".` : e.message;
  } finally {
    AP_OCUPADO = false;
    await abrirTab(TAB_APOYOS[amb]); setEstado(fin, err);
  }
}
async function pApoyos(amb) {
  const c = await ctxApoyos(amb), O_ = amb === 'oper', admin = es('admin') && !semCerrada(), d = document.createElement('div');
  PEND_AP[amb] = c.aj.filter(a => !a.aprobado).length; pintarTabs();
  const pagos = O_ ? 'Operativos' : 'Promotores', cuotaTxt = O_ ? txtCuotaOper() : CUOTAS[pagaCon('prom')];
  let F = [];
  const opcion = (x, i, v, t) => { const n = c.con(x.k, Object.assign({}, x.ap, { paga: v })), on = x.sel.paga === v || (v === true && x.sel.paga === null && x.a.nivel === 'supervisor');
    return `<button class="op${on ? ' on' : ''}" data-pg="${i}" data-v="${v}" aria-pressed="${on}"${admin ? '' : ' disabled'}>${t}<b>${dinero(n)}</b></button>`; };
  const fila = (x, i) => {
    const sub = x.existe ? c.titulo(x.k)[1] : 'no está en lo publicado de la semana';
    const cab = `<td><b>${esc(x.nombre)}</b><div class="note">${esc(sub)}</div>${x.estado === 'Aprobado, falta aplicar' ? '<span class="badge b-az">Aprobado, falta aplicar</span>' : ''}</td>`;
    const nota = `<td class="env">${esc(x.a.nota || '')}<div class="note">${esc(x.a.usuario || '')} · ${fecha(x.a.actualizado_en)}</div></td>`;
    const quitar = admin ? `<button class="mini" data-q="${i}">${x.a.aprobado ? 'Quitar' : 'Rechazar'}</button>` : '';
    if (!x.existe) return `<tr>${cab}<td colspan="${O_ ? 4 : 3}" class="note">No se puede calcular.</td>${nota}<td>${quitar}</td></tr>`;
    const cambios = x.campos.map(f => { const q = x.sel.quita.has(f);
      return `<div${q ? ' class="tachado"' : ''}>${CAMPOS_AP[amb][f]}: ${entero(x.real[f])} → <b>${entero(x.a[f])}</b>${q && admin ? ` <button class="mini" data-dev="${i}" data-f="${f}">Devolver</button>` : ''}</div>`; }).join('');
    const avisos = x.resta.slice(0, 1).map(([f, v]) => `<div class="avisoAp">${CAMPOS_AP[amb][f]} ${entero(x.ap[f])} le quita ${dinero(v - x.cob)}: sin ese cambio cobraría ${dinero(v)}.${admin && x.vivos.length > 1 ? ` <button class="mini" data-sin="${i}" data-f="${f}">Quitar ese cambio</button>` : ''}</div>`).join('')
      || (!distinto(x.cob, x.sin) ? '<div class="note ambar">El apoyo no le cambia el pago.</div>' : '');
    const modos = O_ ? `<td><div class="ops">${x.a.paga == null && x.a.nivel !== 'supervisor' ? opcion(x, i, null, 'Pagar, Porta solo apoyo') : ''}${opcion(x, i, true, 'Pagar')}${opcion(x, i, false, 'Solo apoyo')}</div></td>` : '';
    const verbo = !x.a.aprobado ? 'Aprobar' : x.cambio ? 'Guardar cambio' : x.estado !== 'Aplicado' ? 'Aplicar' : '';
    return `<tr>${cab}<td class="env">${cambios}<div class="note">${c.alcance(x.k, x.ap)}</div>${avisos}</td>${modos}
      <td class="num">${dinero(x.hoy)}</td><td class="num"><b class="${distinto(x.cob, x.hoy) ? (x.cob > x.hoy ? 'ok' : 'mal') : ''}">${dinero(x.cob)}</b></td>${nota}
      <td>${admin && verbo ? `<button class="mini pri" data-ap="${i}"${x.vivos.length ? '' : ' disabled'}>${verbo}</button> ` : ''}${quitar}</td></tr>`;
  };
  const tablaAp = (l, vacio) => l.length ? `<div class="tablewrap" style="max-height:none"><table class="apoyos"><thead><tr><th>${O_ ? 'Puesto' : 'Tienda'}</th><th>Cambio</th>${O_ ? '<th>Cómo cuenta</th>' : ''}<th class="num">Cobra hoy</th><th class="num">Cobraría</th><th>Motivo</th><th></th></tr></thead><tbody>${l.map(x => fila(x, F.indexOf(x))).join('')}</tbody></table></div>` : `<p class="note">${vacio}</p>`;
  const pintar = () => {
    F = c.aj.map(a => evaluarApoyo(c, amb, a)).sort((p, q) => Number(p.a.aprobado) - Number(q.a.aprobado) || String(p.nombre).localeCompare(String(q.nombre), 'es'));
    const rev = F.filter(x => x.estado !== 'Aplicado'), apl = F.filter(x => x.estado === 'Aplicado'), pend = rev.filter(x => x.existe && x.vivos.length);
    const aprob = c.aprobados(), sinAprobar = new Set(c.aj.filter(a => !a.aprobado).map(c.clave));
    const falta = c.cambian(aprob).filter(k => !sinAprobar.has(k));      // ya decidido y el pago todavía no lo refleja
    const conPend = new Map(aprob); pend.forEach(x => conPend.set(x.k, x.ap));
    const tFin = c.total(conPend);
    const tarjeta = (l, v, s, k = '') => `<div class="card"><div class="lbl">${l}</div><div class="val ${k}">${v}</div><div class="sub">${s}</div></div>`;
    $('#cards').innerHTML = tarjeta(`${pagos}: pago de hoy`, dinero(c.totalHoy), esc(cuotaTxt), 'nar') + tarjeta('Por revisar', entero(rev.length), `${entero(apl.length)} ya aplicados`, rev.length ? 'ambar' : 'ok')
      + (rev.length ? tarjeta('Si apruebas todo', dinero(tFin), `${tFin >= c.totalHoy ? '+' : '-'}${dinero(Math.abs(tFin - c.totalHoy))}`) : '');
    d.innerHTML = `<h3 style="margin-top:0">Por revisar</h3>
      ${falta.length ? `<div class="toolbar"><span class="ambar"><b>El pago no está al día:</b> falta aplicar ${entero(falta.length)} ${falta.length === 1 ? 'cambio ya decidido' : 'cambios ya decididos'} (${dinero(c.totalHoy)} → ${dinero(c.total(aprob, falta))}).</span>${admin ? '<button class="mini pri" id="apDia">Poner al día el pago</button>' : ''}</div>` : ''}
      ${tablaAp(rev, `No hay apoyos por revisar. Se capturan cambiando la cuota en ${O_ ? 'Desglose' : 'Alcance tiendas'}.`)}
      ${admin && pend.length > 1 ? `<div class="toolbar" style="margin-top:10px"><button class="pri" id="apTodos">Aprobar los ${entero(pend.length)}</button></div>` : ''}
      <h3>Ya aplicados</h3>${tablaAp(apl, 'Todavía no hay apoyos aplicados al pago.')}
      <p class="note">${semCerrada() ? `Semana en estado ${esc(SEM.estado)}: los apoyos ya no se mueven.` : 'Aprobar aplica el pago de una vez.'}${O_ ? ' "Pagar": la cuota nueva también cuenta para la comisión. "Solo apoyo": solo abre el candado y se paga con la cuota normal.' : ''}</p>
      ${admin && apl.length ? '<div class="toolbar"><span class="grow"></span><button class="mini" id="apNada">Quitar todos del pago</button></div>' : ''}`;
    const b = q => d.querySelector(q), mover = con => { if (!AP_OCUPADO) aplicarApoyosRapido(con, amb).catch(e => { DATOS = {}; setEstado(e.message, true); }); };
    if (b('#apDia')) b('#apDia').onclick = () => mover(true);
    if (b('#apNada')) b('#apNada').onclick = () => mover(false);
    if (b('#apTodos')) b('#apTodos').onclick = () => decidirApoyos(amb, pend, 'aprobar');
  };
  d.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.ap != null) return decidirApoyos(amb, [F[+b.dataset.ap]], 'aprobar');
    if (b.dataset.q != null) return decidirApoyos(amb, [F[+b.dataset.q]], 'quitar');
    const i = b.dataset.pg ?? b.dataset.sin ?? b.dataset.dev; if (i == null) return;
    const x = F[+i], s = { paga: x.sel.paga, quita: new Set(x.sel.quita) };
    if (b.dataset.pg != null) s.paga = { true: true, false: false }[b.dataset.v] ?? null;
    if (b.dataset.sin != null) s.quita.add(b.dataset.f);
    if (b.dataset.dev != null) s.quita.delete(b.dataset.f);
    AP_SEL.set(claveSel(amb, x.k), s); pintar();
  });
  pintar();
  return d;
}
/* aviso en los Resumen: lleva a la lista */
function avisoApoyos(cont, amb) {
  if (!es('admin', 'direccion')) return;
  const n = PEND_AP[amb], p = document.createElement('div'); p.className = 'toolbar';
  p.innerHTML = `${n ? `<span class="ambar"><b>${entero(n)} ${n === 1 ? 'apoyo' : 'apoyos'} por revisar.</b></span>` : ''}<button class="${amb === 'oper' ? 'pri' : 'mini'}">${amb === 'oper' ? 'Apoyos' : 'Ver apoyos'}</button>`;
  p.querySelector('button').onclick = () => abrirTab(TAB_APOYOS[amb]);
  cont.appendChild(p);
}

/* ---------- Operativos: apoyos (Elías 2026-12-21) ----------
   1) Por decidir: una propuesta completa por persona, se aprueba o se declina y la cuenta total va subiendo.
   2) Todos los puestos. Alcance y monto: un alcance editable por producto; la cuota se ajusta sola para llegar a ese alcance.
      Alcances por producto: naturales, cuota, alcance y gap, ya con los cambios de arriba.
   Todo es borrador (st.b) hasta "Guardar y aplicar al pago" (guardarOper). */
const REVS = {};
const estadoRev = () => {
  const s = SEM.semana;
  if (!REVS[s]) { let dec = []; try { dec = JSON.parse(localStorage.getItem('gb_com_dec_' + s) || '[]'); } catch (e) { }
    REVS[s] = { prod: null, margen: 2, ver: '', tabla: 'monto', b: new Map(), dec: new Set(dec), lib: new Map(), modo: new Map(), vistos: new Set() }; }
  return REVS[s];      // b: clave -> apoyo que quedará (null = sin apoyo)
};
window.addEventListener('beforeunload', e => { if (Object.values(REVS).some(r => r.b.size || r.prod)) { e.preventDefault(); e.returnValue = ''; } });
const mismaMezcla = (a, b) => Object.keys(PROD_OPER).every(p => a[p] === b[p]);
const cuotaPara = (nat, meta) => { let q = Math.floor(nat / meta + 1e-9); while (q > 0 && nat / q < meta - 1e-9) q--; return q; };   // la cuota más alta con la que llega a esa meta
const CAMPO_P = { tot: 'cuota_total', temm: 'cuota_temm', porta: 'cuota_porta', pos: 'cuota_pospago' };
const NAT_P = { tot: 'nat_tot', temm: 'nat_temm', porta: 'nat_porta', pos: 'alt_pos' }, MONTO_P = { tot: 'gen', temm: 'tem', porta: 'por' };
const metaP = (nivel, p) => { const e = ESC_OPER[nivel] || ESC_OPER.gerente, l = { tot: e.general, temm: e.temm, porta: e.porta }[p]; return l ? l[l.length - 1][0] : 0.8; };
const vacioAp = a => !a || !Object.values(CAMPO_P).some(f => a[f] != null);
const igualAp = (a, b) => (vacioAp(a) && vacioAp(b)) || (!vacioAp(a) && !vacioAp(b) && Object.values(CAMPO_P).every(f => (a[f] ?? null) === (b[f] ?? null)) && (a.paga ?? null) === (b.paga ?? null));
/* Total o Temm con cuota nueva: paga. Porta o Pospago al 80%: solo liberan. En gerente y subdirector, Porta no paga salvo que se elija. */
const modoAuto = (nivel, a, portaPaga) => (a.cuota_total != null || a.cuota_temm != null || (portaPaga && a.cuota_porta != null) ? (nivel !== 'supervisor' && a.cuota_porta != null ? null : true) : false);
/* deja solo las cuotas que ayudan: una cuota igual o mayor a la normal le baja el alcance */
const soloAyuda = (c, k, a) => { const r = c.real(k), o = Object.assign({}, a); Object.values(CAMPO_P).forEach(f => { if (o[f] != null && Number(o[f]) >= r[f]) o[f] = null; }); return o; };
/* propuesta completa de una persona: lo capturado o lo que le falta para su primer nivel, más lo que haga falta para abrir el candado */
function proponer(c, k, st, a0) {
  const [nivel, nombre] = k.split('|'), b = c.calc(k, null).x, m = st.margen / 100 + 1e-9, r = { ap: a0 ? soloAyuda(c, k, a0) : { nivel, nombre }, falta: [], ops: [], sinVenta: false };
  let portaPaga = false;
  if (!a0) for (const p of ['tot', 'temm', 'porta']) {
    const meta = metaP(nivel, p), al = b['a_' + p], n = b[NAT_P[p]], q = cuotaPara(n, meta);
    if (n > 0 && q > 0 && al < meta && al >= meta - m) { r.ap[CAMPO_P[p]] = q; r.falta.push(`Le ${(meta - al) * 100 < 1.05 && (meta - al) * 100 > 0.95 ? 'falta 1.0 punto' : `faltan ${((meta - al) * 100).toFixed(1)} puntos`} en ${PROD_TXT[p]}`); if (p === 'porta') portaPaga = true; }
  }
  if (c.calc(k, r.ap).x.candado === 'No Cumple') {
    r.ops = ['porta', 'pos'].filter(p => cuotaPara(b[NAT_P[p]], 0.8) > 0).sort((x, y) => b['a_' + y] - b['a_' + x]);
    if (r.ops.length) { const p = r.ops.includes(st.lib.get(k)) ? st.lib.get(k) : r.ops[0]; r.usa = p; r.ap[CAMPO_P[p]] = cuotaPara(b[NAT_P[p]], 0.8); r.falta.push(`Le falta ${PROD_TXT[p]} para liberar la comisión`); }
    else { r.sinVenta = true; r.falta.push('No vendió Porta ni Pospago: no se puede liberar'); }
  }
  r.ap.paga = st.modo.has(k) ? st.modo.get(k) : a0 && a0.paga != null ? a0.paga : modoAuto(nivel, r.ap, portaPaga);
  if (vacioAp(r.ap)) r.ap = null;
  return r;
}
async function pRevisarOper() {
  const st = estadoRev(), admin = es('admin') && !semCerrada(), d = document.createElement('div');
  if (st.prod && mismaMezcla(st.prod, mezclaOper())) st.prod = null;
  let c = await ctxApoyos('oper', st.prod || undefined), K, FILA;
  const NIV = [['supervisor', 'Supervisores'], ['gerente', 'Gerentes'], ['subdirector', 'Subdirectores']], orden = NIV.map(n => n[0]);
  const listar = () => {
    FILA = new Map(c.aj.map(a => [c.clave(a), a])); PEND_AP.oper = c.aj.filter(a => !a.aprobado).length;
    K = c.claves.filter(k => { const n = k.split('|')[1]; return n && n !== 'null'; }).sort((x, y) => orden.indexOf(x.split('|')[0]) - orden.indexOf(y.split('|')[0]) || x.localeCompare(y, 'es'));
  };
  listar(); pintarTabs();
  const actual = k => { const a = FILA.get(k); return a && a.aprobado ? a : null; }, pend = k => { const a = FILA.get(k); return a && !a.aprobado ? a : null; };
  const final = k => (st.b.has(k) ? st.b.get(k) : actual(k));
  const guardaDec = () => { try { localStorage.setItem('gb_com_dec_' + SEM.semana, JSON.stringify([...st.dec])); } catch (e) { } };
  const poner = (k, ap) => {      // deja el borrador; si queda igual a lo que ya está aprobado, no es cambio
    if (vacioAp(ap)) ap = null;
    if (!pend(k) && igualAp(ap, actual(k))) st.b.delete(k); else st.b.set(k, ap);
    st.dec.delete(k); guardaDec();
  };
  const decisiones = () => K.map(k => {
    const a = actual(k), p = pend(k), [nivel] = k.split('|'), antes = c.con(k, a), b = c.calc(k, null).x;
    const cerca = ['tot', 'temm', 'porta'].some(x => b['a_' + x] < metaP(nivel, x) && b['a_' + x] >= metaP(nivel, x) - st.margen / 100 - 1e-9);
    const r = proponer(c, k, st, p || a), cob = c.con(k, r.ap);
    let tipo;
    if (p) tipo = 'capturado';
    else if (cob <= antes + 0.005) return null;
    else tipo = a ? 'corrige' : cerca ? 'cerca' : 'candado';
    if (!admin && tipo !== 'capturado') return null;
    return Object.assign(r, { k, tipo, antes, cob, cercania: Math.max(b.a_porta, b.a_pos), baja: !!a && Object.values(CAMPO_P).some(f => a[f] != null && Number(a[f]) > c.real(k)[f]) });
  }).filter(Boolean).sort((x, y) => ['corrige', 'capturado', 'cerca', 'candado'].indexOf(x.tipo) - ['corrige', 'capturado', 'cerca', 'candado'].indexOf(y.tipo) || y.cercania - x.cercania);
  const modos = nivel => [...(nivel !== 'supervisor' ? [['null', 'Pagar, Porta solo libera']] : []), ['true', 'Pagar'], ['false', 'Solo apoyo']];
  const modoDe = (nivel, ap) => (ap.paga == null ? (nivel === 'supervisor' ? 'true' : 'null') : String(ap.paga));
  const conSigno = v => (v >= 0 ? '+' : '-') + dinero(Math.abs(v));
  const foco = () => { const a = document.activeElement; return a && d.contains(a) && a.dataset.id; };
  const pintar = () => {
    const id = foco(), hoyDe = n => c.claves.filter(k => k.startsWith(n + '|')).reduce((s, k) => s + c.hoy(k), 0), quedaDe = n => c.claves.filter(k => k.startsWith(n + '|')).reduce((s, k) => s + c.con(k, final(k)), 0);
    const cob = (n, f) => c.claves.filter(k => k.startsWith(n + '|') && f(k) > 0.005).length;
    const cards = NIV.map(([n, t]) => [t, hoyDe(n), quedaDe(n), cob(n, c.hoy), cob(n, k => c.con(k, final(k)))]), suma = i => cards.reduce((s, x) => s + x[i], 0), hoy = suma(1), queda = suma(2);
    $('#cards').innerHTML = [...cards, ['Total operativos', hoy, queda, suma(3), suma(4)]].map(([t, h, f, n, m], i) => `<div class="card${i === 3 ? ' tot' : ''}"><div class="lbl">${t}</div><div class="val ${distinto(h, f) ? (f > h ? 'ok' : 'mal') : i === 3 ? 'nar' : ''}">${dinero(f)}</div>
      <div class="sub">${distinto(h, f) ? `Hoy ${dinero(h)} · ${conSigno(f - h)}` : 'Sin cambio'} · cobran ${entero(m)}${m !== n ? ` (hoy ${entero(n)})` : ''}</div></div>`).join('');
    /* 1) por decidir */
    const dec = decisiones(), linea = (k, ap) => { const n = c.calc(k, null).x, x = c.calc(k, ap).x, r = c.real(k);
      return Object.keys(CAMPO_P).filter(p => ap && ap[CAMPO_P[p]] != null).map(p => `<div class="lin"><b>${PROD_TXT[p]}</b><span>${entero(n[NAT_P[p]])} de ${entero(r[CAMPO_P[p]])}</span><span>${pct(n['a_' + p])} → <b>${pct(x['a_' + p])}</b></span><span>cuota ${entero(r[CAMPO_P[p]])} → <b>${entero(ap[CAMPO_P[p]])}</b></span></div>`).join(''); };
    const filaDec = x => {
      const i = K.indexOf(x.k), [nivel, nombre] = x.k.split('|'), hecho = st.b.has(x.k), ap = hecho ? st.b.get(x.k) : x.ap, declinado = hecho ? pend(x.k) && !ap : st.dec.has(x.k);
      const aprobado = hecho && !declinado, cob = c.con(x.k, declinado ? actual(x.k) : ap), si = queda - c.con(x.k, final(x.k)) + cob;
      const mo = !declinado && ap ? modos(nivel).map(([v, t]) => [v, t, c.con(x.k, Object.assign({}, ap, { paga: { true: true, false: false }[v] ?? null }))]) : [];
      const difiere = mo.some(q => distinto(q[2], mo[0][2])), v0 = c.calc(x.k, actual(x.k)).x, v1 = ap ? c.calc(x.k, ap).x : null;
      const que = { corrige: x.baja ? 'El apoyo que ya tiene le baja el pago' : 'Su apoyo está incompleto', capturado: `Lo capturó ${esc((pend(x.k) || {}).usuario || '')}`, cerca: '', candado: '' }[x.tipo];
      const opera = !admin ? '' : hecho || declinado ? `<span class="badge ${declinado ? 'b-gr' : 'b-ok'}">${declinado ? 'Declinado' : 'Aprobado'}</span><button class="mini" data-des="${i}" data-id="des${i}">Deshacer</button>`
        : `<button class="pri" data-ok="${i}" data-id="ok${i}"${x.cob <= x.antes + 0.005 && !x.ap ? ' disabled' : ''}>Aprobar</button><button data-no="${i}" data-id="no${i}">Declinar</button>`;
      return `<div class="dec${aprobado ? ' si' : declinado ? ' no' : ''}"><div><b>${esc(nombre)}</b><div class="note">${NIVEL_TXT[nivel]}${que ? ` · ${que}` : ''}</div></div>
        <div>${x.falta.length ? `<div class="falta">${esc(x.falta.join('. '))}.</div>` : ''}${x.tipo === 'corrige' && !ap ? '<div class="lin"><b>Quitar su apoyo</b></div>' : linea(x.k, ap)}
          ${x.tipo !== 'corrige' && x.tipo !== 'capturado' ? '' : Object.keys(CAMPO_P).filter(p => { const o = FILA.get(x.k)[CAMPO_P[p]]; return o != null && Number(o) > c.real(x.k)[CAMPO_P[p]]; }).map(p => `<div class="note">Se quita la cuota ${PROD_TXT[p]} de ${entero(FILA.get(x.k)[CAMPO_P[p]])}: es más alta que la normal (${entero(c.real(x.k)[CAMPO_P[p]])}).</div>`).join('')}
          ${admin && !hecho && !declinado && x.ops.length > 1 ? `<button class="mini" data-lib="${i}" data-p="${x.ops.find(p => p !== x.usa)}">Mejor liberar con ${PROD_TXT[x.ops.find(p => p !== x.usa)]}</button>` : ''}
          ${difiere && !declinado ? `<div class="modo">${mo.map(([v, t, q]) => `<button class="mini${modoDe(nivel, ap) === v ? ' on' : ''}" data-modo="${i}" data-v="${v}"${admin ? '' : ' disabled'}>${t} ${dinero(q)}</button>`).join('')}</div>` : ''}
          ${v1 && !declinado && nivel === 'supervisor' && ap.cuota_porta != null && v1.por > v0.por ? `<div class="note ambar">Con esa cuota Porta queda en ${pct(v1.a_porta)} y también le paga Porta ${dinero(v1.por)}.</div>` : ''}</div>
        <div class="num"><span class="tit">Cobra hoy</span>${dinero(c.hoy(x.k))}</div><div class="num"><span class="tit">${aprobado || declinado ? 'Queda' : 'Cobraría'}</span><b class="grande ${cob > c.hoy(x.k) + 0.005 ? 'ok' : cob < c.hoy(x.k) - 0.005 ? 'mal' : ''}">${dinero(cob)}</b></div>
        <div class="num"><span class="tit">${aprobado || declinado ? 'Cuenta total' : 'Total quedaría'}</span><b>${dinero(aprobado || declinado ? queda : si)}</b></div><div class="acc">${opera}</div></div>`;
    };
    const faltan = dec.filter(x => !st.b.has(x.k) && !st.dec.has(x.k)).length;
    /* 2) y 3) tablas de todos */
    const tocado = k => st.b.has(k) || !!FILA.get(k), lista = K.filter(k => (!st.ver || (st.ver === 'apoyo' ? tocado(k) : k.startsWith(st.ver + '|'))));
    const nom = k => `<td class="nom"><b>${esc(k.split('|')[1])}</b><div class="note">${NIVEL_TXT[k.split('|')[0]]}${st.b.has(k) ? ' · <span class="ambar">sin guardar</span>' : actual(k) ? ' · con apoyo' : ''}</div></td>`;
    const filaMonto = k => {
      const i = K.indexOf(k), nivel = k.split('|')[0], ap = final(k), x = c.calc(k, ap).x, r = c.real(k), cerrado = x.candado === 'No Cumple', tot = c.con(k, ap), h = c.hoy(k);
      const celda = p => { const f = CAMPO_P[p], n = x[NAT_P[p]], cambia = ap && ap[f] != null && Number(ap[f]) !== r[f], puede = admin && n > 0 && r[f] > 0, al = x['a_' + p];
        return `<td class="cel${cambia ? ' camb' : ''}">${r[f] > 0 ? `<input type="number" step="0.1" min="0" data-alc="${i}" data-p="${p}" data-id="alc${i}${p}" value="${(numA(al) * 100).toFixed(1)}" aria-label="Alcance ${PROD_TXT[p]} de ${esc(k.split('|')[1])}"${puede ? '' : ' disabled'}>%` : '<span class="note">sin cuota</span>'}
          ${MONTO_P[p] ? `<div class="${cerrado && x[MONTO_P[p]] ? 'tachado' : x[MONTO_P[p]] ? 'ok' : 'note'}">${dinero(x[MONTO_P[p]])}</div>` : `<div class="note">${numA(al) >= 0.8 ? 'libera' : 'no libera'}</div>`}
          ${cambia ? `<div class="note">cuota ${entero(r[f])} → ${entero(ap[f])}</div>` : ''}${puede && (p === 'porta' || p === 'pos') && numA(al) < 0.8 ? `<button class="mini" data-och="${i}" data-p="${p}" data-id="och${i}${p}">Poner al 80%</button>` : ''}</td>`; };
      const sel = !vacioAp(ap) ? `<select data-sel="${i}" data-id="sel${i}" aria-label="Cómo cuenta el apoyo"${admin ? '' : ' disabled'}>${modos(nivel).map(([v, t]) => `<option value="${v}"${modoDe(nivel, ap) === v ? ' selected' : ''}>${t}</option>`).join('')}</select>` : '<span class="note">Sin apoyo</span>';
      return `<tr class="${st.b.has(k) ? 'elegida' : ''}">${nom(k)}${Object.keys(CAMPO_P).map(celda).join('')}<td>${sel}${admin && st.b.has(k) ? `<br><button class="mini" data-des="${i}">Deshacer</button>` : admin && !vacioAp(ap) ? `<br><button class="mini" data-quita="${i}">Quitar apoyo</button>` : ''}</td>
        <td class="num">${dinero(h)}</td><td class="num"><b class="grande ${distinto(tot, h) ? (tot > h ? 'ok' : 'mal') : ''}">${dinero(tot)}</b>${cerrado && x.gen + x.tem + x.por > 0 ? '<div class="note mal">Sin liberar</div>' : ''}</td></tr>`;
    };
    const filaAlc = k => { const ap = final(k), nivel = k.split('|')[0], x = c.calc(k, ap).x, r = c.real(k);
      return `<tr class="${st.b.has(k) ? 'elegida' : ''}">${nom(k)}${Object.keys(CAMPO_P).map(p => { const f = CAMPO_P[p], cu = ap && ap[f] != null ? Number(ap[f]) : r[f], n = numA(x[NAT_P[p]]), g = n - cu, camb = cu !== r[f];
        return `<td class="num sep">${entero(n)}</td><td class="num${camb ? ' camb' : ''}"><b>${entero(cu)}</b>${camb ? `<div class="note">era ${entero(r[f])}</div>` : ''}</td><td class="num ${numA(x['a_' + p]) >= metaP(nivel, p) ? 'ok' : ''}">${r[f] ? pct(x['a_' + p]) : ''}</td><td class="num ${g < 0 ? 'mal' : ''}">${entero(g)}</td>`; }).join('')}</tr>`; };
    const pie = `<tr class="pie"><td>Total</td>${['tot', 'temm', 'porta'].map(p => `<td>${dinero(lista.reduce((s, k) => { const x = c.calc(k, final(k)).x; return s + (x.candado === 'No Cumple' ? 0 : x[MONTO_P[p]]); }, 0))}</td>`).join('')}<td></td><td></td><td class="num">${dinero(lista.reduce((s, k) => s + c.hoy(k), 0))}</td><td class="num"><b class="grande">${dinero(lista.reduce((s, k) => s + c.con(k, final(k)), 0))}</b></td></tr>`;
    const prod = st.prod || mezclaOper(), tog = p => `<div class="par">${['original', 'benber'].map(m => `<button data-prod="${p}" data-m="${m}" class="${prod[p] === m ? 'on' : ''}" aria-pressed="${prod[p] === m}"${admin ? '' : ' disabled'}>${CORTO_CU[m]}</button>`).join('')}</div>`;
    const filtro = `<div class="par filtro">${[['', 'Todos'], ...NIV, ['apoyo', 'Solo con apoyo']].map(([v, t]) => `<button data-ver="${v}" class="${st.ver === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const viejo = st.prod ? [] : c.claves.filter(k => !st.b.has(k) && distinto(c.con(k, actual(k)), c.hoy(k))), hay = st.b.size || st.prod || viejo.length;
    d.innerHTML = `${semCerrada() ? `<p class="note">Semana en estado ${esc(SEM.estado)}: los apoyos ya no se mueven.</p>` : ''}
      <div class="toolbar" style="margin-top:0"><h3 style="margin:0">1. Por decidir${dec.length ? ` (${faltan ? `faltan ${entero(faltan)} de ${entero(dec.length)}` : 'listo'})` : ''}</h3><span class="grow"></span>${admin ? `<label>Mostrar a quienes les falten hasta <select data-margen="1">${[1, 2, 3, 5].map(n => `<option value="${n}"${st.margen === n ? ' selected' : ''}>${n} ${n === 1 ? 'punto' : 'puntos'}</option>`).join('')}</select></label>` : ''}</div>
      ${dec.length ? `<div class="decs">${dec.map(filaDec).join('')}</div>` : '<p class="note">Nadie por decidir.</p>'}
      <div class="toolbar"><h3 style="margin:0">2. Todos los puestos</h3><div class="par filtro">${[['monto', 'Alcance y monto'], ['prod', 'Alcances por producto']].map(([v, t]) => `<button data-tabla="${v}" class="${st.tabla === v ? 'on' : ''}">${t}</button>`).join('')}</div><span class="grow"></span>${filtro}</div>
      ${st.prod ? `<p class="note ambar"><b>Cambiaste la cuota de pago, sin guardar.</b> Hoy se paga con ${esc(txtCuotaOper())}.</p>` : ''}
      ${st.tabla === 'monto' ? `<p class="note">Escribe el alcance que quieres y la cuota se ajusta sola. Para cobrar, Porta o Pospago deben llegar a 80%.</p>
      <div class="tablewrap" style="max-height:none"><table class="apoyos montos"><thead><tr><th>Puesto</th><th>Total</th><th>Temm</th><th>Porta</th><th>Pospago</th><th>Apoyo</th><th class="num">Cobra hoy</th><th class="num">Total a pagar</th></tr></thead><tbody>${lista.map(filaMonto).join('')}${pie}</tbody></table></div>` : `<p class="note">Elige arriba de cada producto con qué cuota se paga. Las cuotas marcadas ya traen el apoyo.</p>
      <div class="tablewrap" style="max-height:none"><table class="apoyos alcs"><thead><tr><th rowspan="2">Puesto</th>${Object.keys(CAMPO_P).map(p => `<th colspan="4" class="sep">${PROD_TXT[p]} ${tog(p)}</th>`).join('')}</tr><tr>${Object.keys(CAMPO_P).map(() => '<th class="num sep">Nat.</th><th class="num">Cuota</th><th class="num">Alc.</th><th class="num">Gap</th>').join('')}</tr></thead><tbody>${lista.map(filaAlc).join('')}</tbody></table></div>`}
      ${admin ? `<div class="barraFin"><span><b>${st.b.size ? `${entero(st.b.size)} ${st.b.size === 1 ? 'cambio' : 'cambios'} sin guardar` : st.prod ? 'Cuota de pago sin guardar' : viejo.length ? 'Falta aplicar apoyos ya aprobados' : 'Sin cambios'}</b></span><span class="grow"></span><span>Operativos: hoy ${dinero(hoy)}${distinto(hoy, queda) ? ` → <b>${dinero(queda)}</b> (${conSigno(queda - hoy)})` : ''}</span>${st.b.size || st.prod ? '<button data-tira="1">Descartar</button>' : ''}<button class="pri" data-guarda="1" data-id="guarda"${hay ? '' : ' disabled'}>Guardar y aplicar al pago</button></div>` : ''}`;
    if (id) { const e = d.querySelector(`[data-id="${id}"]`); if (e) e.focus({ preventScroll: true }); }
  };
  /* si se da clic en un botón justo después de escribir, primero debe llegar el clic y luego repintar */
  let abajo = false, espera = false;
  d.addEventListener('pointerdown', () => { abajo = true; window.addEventListener('pointerup', () => { abajo = false; if (espera) setTimeout(() => { if (espera) { espera = false; pintar(); } }, 0); }, { once: true }); });
  const luego = () => { if (abajo) espera = true; else setTimeout(pintar, 0); };
  const base = k => Object.assign({ nivel: k.split('|')[0], nombre: k.split('|')[1] }, final(k) || (st.b.has(k) ? {} : pend(k)) || {});
  const ponCuota = (k, p, q, paga) => {      // q null = cuota normal
    const a = soloAyuda(c, k, base(k)), nivel = k.split('|')[0]; a[CAMPO_P[p]] = q;
    if (!st.modo.has(k)) { const f = FILA.get(k); a.paga = f && f.paga != null ? f.paga : modoAuto(nivel, a, paga || (a.cuota_porta != null && nivel === 'supervisor' && c.calc(k, a).x.a_porta >= 1 && p !== 'pos' && a.paga === true)); } else a.paga = st.modo.get(k);
    poner(k, a);
  };
  const ponAlcance = (k, p, meta) => {
    const n = c.calc(k, null).x[NAT_P[p]], r = c.real(k)[CAMPO_P[p]];
    if (n / r >= meta - 1e-9) { ponCuota(k, p, null); return setEstado(`${PROD_TXT[p]} regresa a su cuota normal (${entero(r)}): ahí ya está en ${pct(n / r)}. Un apoyo solo sube el alcance.`); }
    const q = cuotaPara(n, meta);
    ponCuota(k, p, Math.max(q, 1), p === 'porta' && meta >= metaP(k.split('|')[0], 'porta') && meta > 0.8);
    setEstado(q < 1 ? `Con ${entero(n)} ${n === 1 ? 'venta' : 'ventas'} de ${PROD_TXT[p]}, lo más que alcanza es ${pct(n)} (cuota 1).` : `${k.split('|')[1]}: ${PROD_TXT[p]} con cuota ${entero(q)} queda en ${pct(n / q)}.`);
  };
  const mezclar = async prod => {
    st.prod = mismaMezcla(prod, mezclaOper()) ? null : prod; c = await ctxApoyos('oper', st.prod || undefined); listar();
    [...st.b].forEach(([k, a]) => { if (a) poner(k, soloAyuda(c, k, a)); }); pintar();      // una cuota que ya no ayuda con la nueva mezcla se quita
  };
  d.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || b.disabled || AP_OCUPADO) return;
    const D = b.dataset, k = K[+(D.ok ?? D.no ?? D.des ?? D.lib ?? D.modo ?? D.och ?? D.quita)]; espera = false;
    if (D.guarda) return guardarOper(st, c);
    if (D.tira) { if (!confirm('¿Descartar los cambios sin guardar?')) return; st.b.clear(); st.modo.clear(); st.lib.clear(); setEstado(''); return st.prod ? mezclar(mezclaOper()).catch(x => setEstado(x.message, true)) : pintar(); }
    if (D.prod) return mezclar(Object.assign({}, st.prod || mezclaOper(), { [D.prod]: D.m })).catch(x => setEstado(x.message, true));
    if (D.tabla) { st.tabla = D.tabla; return pintar(); }
    if (D.ver != null) { st.ver = D.ver; return pintar(); }
    if (D.ok != null) { const x = decisiones().find(q => q.k === k); if (x) poner(k, x.ap); if (x && pend(k) && vacioAp(x.ap)) st.b.set(k, null); }
    if (D.no != null) { if (pend(k)) st.b.set(k, null); st.dec.add(k); guardaDec(); }
    if (D.des != null) { st.b.delete(k); st.dec.delete(k); st.modo.delete(k); st.lib.delete(k); guardaDec(); }
    if (D.lib != null) st.lib.set(k, D.p);
    if (D.modo != null) ponModo(k, D.v);
    if (D.och != null) ponAlcance(k, D.p, 0.8);
    if (D.quita != null) poner(k, null);
    pintar();
  });
  const ponModo = (k, v) => { const p = { true: true, false: false }[v] ?? null; st.modo.set(k, p); if (final(k) && !(pend(k) && !st.b.has(k))) { const a = Object.assign({}, final(k), { paga: p }); if (st.b.has(k) || decisiones().every(x => x.k !== k)) poner(k, a); } };
  d.addEventListener('change', e => {
    const t = e.target, D = t.dataset;
    if (D.margen) { st.margen = Number(t.value); return luego(); }
    if (D.sel != null) { const k = K[+D.sel], p = { true: true, false: false }[t.value] ?? null; st.modo.set(k, p); poner(k, Object.assign({}, final(k), { paga: p })); return luego(); }
    if (D.alc != null) {
      const v = Number(t.value);
      if (t.value.trim() === '' || !Number.isFinite(v) || v <= 0 || v > 1000) setEstado('Escribe un alcance entre 1 y 1000 %.', true); else ponAlcance(K[+D.alc], D.p, v / 100);
      luego();
    }
  });
  pintar();
  return d;
}
/* guarda el borrador (altas, cambios y bajas de apoyos, y la cuota por producto) y aplica el pago */
async function guardarOper(st, vista) {
  if (AP_OCUPADO) return;
  AP_OCUPADO = true; document.querySelectorAll('#panels button').forEach(b => { b.disabled = true; });
  let guardado = false, fin = '', err = false;
  try {
    setEstado('Revisando que nada haya cambiado...');
    await totalesFrescos();
    if (semCerrada()) throw new Error(`${SEM.semana} está en estado ${SEM.estado}: regrésala a previo para mover apoyos.`);
    const { data: cola, error: e0 } = await sb.from('com_trabajos').select('id').eq('semana', SEM.semana).in('estado', ['pendiente', 'en_proceso']);
    if (e0) throw new Error(e0.message);
    if (cola.length) throw new Error(`El PC está calculando ${SEM.semana}. Espera a que termine y vuelve a intentarlo.`);
    const prod = st.prod && !mismaMezcla(st.prod, mezclaOper()) ? st.prod : null, c = await ctxApoyos('oper', prod || undefined);
    const de = (x, k) => x.aj.find(a => x.clave(a) === k), ap = c.aprobados(), nom = k => k.split('|')[1];
    for (const [k, a] of st.b) {
      const v = de(vista, k), n = de(c, k);
      if (!!v !== !!n || (v && (v.actualizado_en !== n.actualizado_en || !!v.aprobado !== !!n.aprobado))) { st.b.delete(k); throw new Error(`El apoyo de ${nom(k)} cambió mientras lo revisabas. Ya se muestra el actual; vuelve a decidirlo.`); }
      if (a) ap.set(k, a); else ap.delete(k);
    }
    const antes = c.totalHoy, despues = c.total(ap), camb = c.cambian(ap), sin = [...st.b.keys()].filter(k => !camb.includes(k));
    const lin = [...camb.map(k => `${nom(k)}: ${dinero(c.hoy(k))} → ${dinero(c.con(k, ap.get(k)))}`), ...sin.map(k => `${nom(k)}: sin cambio en su pago`)];
    if (!confirm(`¿Guardar y aplicar al pago de ${SEM.semana}?\n\nOperativos: ${dinero(antes)} → ${dinero(despues)}${prod ? `\nCuota de pago: ${txtCuotaOper()} → ${txtCuotaOper(prod)}` : ''}\n\n${lin.slice(0, 15).join('\n')}${lin.length > 15 ? `\ny ${lin.length - 15} más` : ''}`)) { fin = 'No se guardó nada; tus cambios siguen en pantalla.'; return; }
    setEstado('Guardando...');
    if (prod) { await aplicarMezclaOper(prod); guardado = true; } st.prod = null;
    for (const [k, a] of [...st.b]) {
      const f = de(c, k), ahora = new Date().toISOString(), t = sb.from('com_ajustes_oper'), [nivel, nombre] = k.split('|');
      if (!a && !f) { st.b.delete(k); continue; }
      const val = a && Object.assign(Object.fromEntries(Object.values(CAMPO_P).map(x => [x, a[x] ?? null])), { paga: a.paga ?? null, aprobado: true, aprobado_por: YO.nombre || '', aprobado_en: ahora, actualizado_en: ahora });
      let q;
      if (!f) q = t.insert(Object.assign({ semana: SEM.semana, nivel, nombre, nota: 'Apoyo: ' + Object.keys(CAMPO_P).filter(p => a[CAMPO_P[p]] != null).map(p => `${PROD_TXT[p]} ${c.real(k)[CAMPO_P[p]]} → ${a[CAMPO_P[p]]}`).join(', '), usuario: YO.nombre || '' }, val));
      else { q = (a ? t.update(val) : t.delete()).eq('semana', SEM.semana).eq('nivel', nivel).eq('nombre', nombre); if (f.actualizado_en) q = q.eq('actualizado_en', f.actualizado_en); }
      const { data, error } = await q.select('semana');
      if (error) throw new Error(error.message);
      if (!data || data.length !== 1) throw new Error(`No se guardó el apoyo de ${nombre}: alguien lo cambió o tu usuario no tiene permiso.`);
      guardado = true; st.b.delete(k); st.modo.delete(k); st.lib.delete(k);
    }
    await aplicarApoyosRapido(true, 'oper', true);
    fin = `Guardado y aplicado al pago. Operativos: ${dinero(antes)} → ${dinero(despues)}.`;
  } catch (e) {
    DATOS = {}; err = true;
    fin = guardado ? `Se guardó una parte, pero falta aplicarla al pago: ${e.message}. Vuelve a dar "Guardar y aplicar al pago".` : e.message;
  } finally {
    AP_OCUPADO = false;
    await abrirTab('apO'); setEstado(fin, err);
  }
}

async function pNomina() {
  const pr = await cargar('promotores', pagaCon('prom')), op = await cargar('operativos', pagaCon('oper'));
  const m = new Map();
  pr.filter(f => f.usuario_fw && f.usuario_fw !== 'NO REGISTRO').forEach(f => {
    const k = 'P|' + f.usuario_fw, x = m.get(k) || { tipo: 'Promotor', nombre: f.promotor, usuario_fw: f.usuario_fw, gerente: f.gerente, supervisor: f.supervisor, tiendas: 0, comision: 0 };
    x.tiendas++; x.comision += f.comision || 0; m.set(k, x);
  });
  op.filter(f => f.nivel !== 'piso').forEach(f => m.set('O|' + f.nivel + f.nombre, { tipo: f.nivel[0].toUpperCase() + f.nivel.slice(1), nombre: f.nombre, usuario_fw: '', gerente: f.gerente, supervisor: f.supervisor, tiendas: null, comision: f.comision || 0 }));
  const filas = [...m.values()].map(x => Object.assign(x, { comision: Math.round(x.comision * 100) / 100 }));
  const total = filas.reduce((a, f) => a + f.comision, 0);
  const t = tabla({
    filas, filtros: ['tipo', 'gerente'], exportar: 'Nomina comisiones',
    nota: `Monto a pagar por persona (suma de todas sus tiendas). Total ${dinero(total)}. Promotores con cuota ${esc(CUOTAS[pagaCon('prom')])}, operativos con ${esc(CUOTAS[pagaCon('oper')])}.` + (SEM.estado === 'previo' ? ' <b class="ambar">La semana sigue en PREVIO.</b>' : ''),
    cols: [{ k: 'tipo', t: 'Tipo' }, { k: 'nombre', t: 'Nombre' }, { k: 'usuario_fw', t: 'Usuario FW' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'tiendas', t: 'Tiendas', tipo: 'n' }, { k: 'comision', t: 'A pagar', tipo: '$' }],
  });
  return t;
}

/* ---------- promotores: layout, diferencias, ajustes ---------- */
async function pLayoutProm() {
  const pr = await cargar('promotores'), m = new Map();
  pr.filter(f => f.usuario_fw && f.usuario_fw !== 'NO REGISTRO').forEach(f => {
    const x = m.get(f.usuario_fw) || { usuario: f.usuario_fw, nombre: f.promotor, gerente: f.gerente, supervisor: f.supervisor, temm: 0, total_alc: 0, total: 0 };
    x.temm += f.comision_temm || 0; x.total_alc += f.comision_prepago || 0; x.total += f.comision || 0; m.set(f.usuario_fw, x);
  });
  const r2 = v => Math.round(v * 100) / 100;
  const filas = [...m.values()].map(x => Object.assign(x, { temm: r2(x.temm), total_alc: r2(x.total_alc), total: r2(x.total) })).filter(x => x.total > 0).sort((a, b) => b.total - a.total);
  const tot = filas.reduce((a, f) => a + f.total, 0);
  $('#cards').innerHTML = `<div class="card"><div class="lbl">Layout promotores</div><div class="val nar">${dinero(tot)}</div><div class="sub">${entero(filas.length)} promotores con pago</div></div>`;
  return tabla({ filas, filtros: ['gerente', 'supervisor'], exportar: 'Layout promotores',
    nota: 'Lo que se paga a cada promotor esta semana (suma de sus tiendas).' + (SEM.estado === 'previo' ? ' <b class="ambar">La semana sigue en PREVIO.</b>' : '') + avisoVista(),
    cols: [{ k: 'usuario', t: 'Usuario' }, { k: 'nombre', t: 'Nombre' }, { k: 'temm', t: 'Comisión alcance Temm', tipo: '$' },
      { k: 'total_alc', t: 'Comisión alcance Total', tipo: '$' }, { k: 'total', t: 'Comisión total', tipo: '$' },
      { k: 'gerente', t: 'Gerente', soloPantalla: true }, { k: 'supervisor', t: 'Supervisor', soloPantalla: true }] });
}

async function pDiferencias() {
  const li = (await cargar('lineas')).filter(f => f.grupo === 'No impactada' || f.grupo === 'No pagada');
  const por = {}; li.forEach(f => por[f.causa || 'Sin causa'] = (por[f.causa || 'Sin causa'] || 0) + 1);
  $('#cards').innerHTML = Object.entries(por).sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([c, n]) => `<div class="card"><div class="lbl">${esc(c)}</div><div class="val">${entero(n)}</div><div class="sub">líneas</div></div>`).join('');
  return tabla({ filas: li, filtros: ['causa', 'grupo', 'gerente', 'supervisor', 'cadena'], exportar: 'Diferencias',
    nota: 'Líneas registradas por el promotor que no pagaron: no impactadas (sin alta en proforma) y altas que no pagan. La causa sale del estatus en registros de Telefónica, la vinculación (enrolamiento) y las recargas de ARIX.',
    cols: [{ k: 'dn', t: 'DN' }, { k: 'tienda', t: 'Tienda' }, { k: 'idpdv', t: 'IDPDV' }, { k: 'promotor', t: 'Promotor' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'grupo', t: 'Grupo', html: f => f.grupo ? `<span class="badge ${GRUPO_CLASE[f.grupo] || 'b-gr'}">${esc(f.grupo)}</span>` : '' },
      { k: 'estatus', t: 'Estatus' }, { k: 'causa', t: 'Causa' }, { k: 'producto', t: 'Producto' },
      { k: 'fecha_registro', t: 'Fecha registro', tipo: 'f' }, { k: 'potencial', t: 'Habría pagado', tipo: '$' }] });
}


/* ---------- comparativos de cuota ---------- */
async function pCompara() {
  const cs = cuotasSem();
  if (!cs.includes('benber') || !cs.includes('original')) { const d = document.createElement('div'); d.innerHTML = '<div class="vacio">Esta semana se publicó con una sola cuota.</div>'; return d; }
  const b = await cargar('promotores', 'benber'), o = await cargar('promotores', 'original'), m = new Map();
  const llave = f => f.usuario_fw + '|' + f.idpdv;
  b.forEach(f => m.set(llave(f), { promotor: f.promotor, usuario_fw: f.usuario_fw, tienda: f.tienda, idpdv: f.idpdv, gerente: f.gerente, supervisor: f.supervisor,
    cb: f.cuota_total, ab: f.alcance_total, tb: f.alcance_temm, benber: f.comision || 0, original: 0 }));
  o.forEach(f => { const x = m.get(llave(f)) || { promotor: f.promotor, usuario_fw: f.usuario_fw, tienda: f.tienda, idpdv: f.idpdv, gerente: f.gerente, supervisor: f.supervisor, benber: 0 };
    Object.assign(x, { co: f.cuota_total, ao: f.alcance_total, to: f.alcance_temm, original: f.comision || 0 }); m.set(llave(f), x); });
  const filas = [...m.values()].map(x => Object.assign(x, { dif: Math.round((x.original - x.benber) * 100) / 100 }));
  const sb_ = filas.reduce((a, f) => a + f.benber, 0), so = filas.reduce((a, f) => a + f.original, 0), cambia = filas.filter(f => Math.abs(f.dif) > 0.005).length;
  $('#cards').innerHTML = [[CUOTAS.benber + (pagaCon('prom') === 'benber' ? ' (paga)' : ''), dinero(sb_), ''], [CUOTAS.original + (pagaCon('prom') === 'original' ? ' (paga)' : ''), dinero(so), ''], ['Diferencia', dinero(so - sb_), `${entero(cambia)} filas cambian`]]
    .map(([l, v, x], i) => `<div class="card"><div class="lbl">${l}</div><div class="val ${i === 2 ? (so - sb_ < 0 ? 'mal' : 'ambar') : 'nar'}">${v}</div><div class="sub">${x}</div></div>`).join('');
  const t = tabla({ filas, filtros: ['gerente', 'supervisor'], exportar: 'Comparativo cuotas',
    extra: '<label style="font-size:13px"><input type="checkbox" class="soloCambia"> Solo los que cambian</label>',
    nota: 'Comisión de cada promotor por tienda con la cuota Benber y con la de Telefónica. Diferencia = Telefónica menos Benber.',
    cols: [{ k: 'promotor', t: 'Promotor' }, { k: 'usuario_fw', t: 'Usuario FW' }, { k: 'tienda', t: 'Tienda' }, { k: 'idpdv', t: 'IDPDV' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'cb', t: 'Cuota Benber', tipo: 'n' }, { k: 'co', t: 'Cuota Telefónica', tipo: 'n' }, { k: 'ab', t: '% Alcance Benber', tipo: '%' }, { k: 'ao', t: '% Alcance Telefónica', tipo: '%' },
      { k: 'tb', t: '% Temm Benber', tipo: '%' }, { k: 'to', t: '% Temm Telefónica', tipo: '%' },
      { k: 'benber', t: 'Comisión Benber', tipo: '$' }, { k: 'original', t: 'Comisión Telefónica', tipo: '$' }, { k: 'dif', t: 'Diferencia', tipo: '$' }] });
  const todas = filas.slice();
  t.querySelector('.soloCambia').onchange = e => { filas.length = 0; filas.push(...(e.target.checked ? todas.filter(f => Math.abs(f.dif) > 0.005) : todas)); t.redibujar(); };
  return t;
}

async function pProforma() {
  const ti = (await cargar('tiendas')).map(f => Object.assign({}, f.datos || {}, f));
  const por = {}; ti.forEach(f => por[f.ProformaDiferente || 'Sin dato'] = (por[f.ProformaDiferente || 'Sin dato'] || 0) + 1);
  $('#cards').innerHTML = ['Igual', 'Diferente', 'No viene en proforma', 'Sin Temm en proforma'].map(k => `<div class="card"><div class="lbl">${k}</div><div class="val ${k === 'Diferente' && por[k] ? 'mal' : k === 'Igual' ? 'ok' : ''}">${entero(por[k] || 0)}</div><div class="sub">tiendas</div></div>`).join('');
  return tabla({ filas: ti, filtros: ['ProformaDiferente', 'gerente', 'supervisor', 'cadena'], exportar: 'Cuota proforma vs Telefonica',
    nota: 'La cuota de la proforma no paga: se compara contra la cuota diaria de Telefónica sumada por semana, y debe ser igual. Diferencia = proforma menos Telefónica.',
    cols: [{ k: 'idpdv', t: 'IDPDV' }, { k: 'tienda', t: 'Tienda' }, { k: 'cadena', t: 'Cadena' }, { k: 'gerente', t: 'Gerente' }, { k: 'supervisor', t: 'Supervisor' },
      { k: 'ProformaDiferente', t: 'Resultado', html: f => f.ProformaDiferente ? `<span class="badge ${f.ProformaDiferente === 'Igual' ? 'b-ok' : f.ProformaDiferente === 'Diferente' ? 'b-no' : 'b-gr'}">${esc(f.ProformaDiferente)}</span>` : '' },
      { k: 'CuotaTotalOriginal', t: 'Total Telefónica', tipo: 'n' }, { k: 'CuotaTotalProforma', t: 'Total proforma', tipo: 'n' }, { k: 'DifProformaTotal', t: 'Dif. total', tipo: 'n' },
      { k: 'CuotaTemmOriginal', t: 'Temm Telefónica', tipo: 'n' }, { k: 'CuotaTemmProforma', t: 'Temm proforma', tipo: 'n' }, { k: 'DifProformaTemm', t: 'Dif. Temm', tipo: 'n' }] });
}

/* ---------- desgloses en Excel con el formato de "Base Desglose GB" ---------- */
const NAR = 'EE6602', OSC = '17191D', SUA = 'FCE3D0';
function fmtCol(n) {
  n = String(n).toLowerCase();
  if (n.includes('comision') || ['pvp', 'montopagoalta', 'recargaacumulada'].includes(n)) return '"$"#,##0.00';
  if (n.includes('alcance') || n.startsWith('%')) return '0.0%';
  if (n.startsWith('fecha')) return 'dd/mm/yyyy';
  return null;
}
const aFecha = v => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : v; };
function hojaXls(cols, filas, { fh = 2, ft = 1, totales = [], ocultas = [], anchos = {} } = {}) {
  const aoa = [];
  for (let i = 1; i < fh; i++) aoa.push([]);
  aoa.push(cols);
  filas.forEach(f => aoa.push(cols.map(c => { const v = f[c]; return v == null ? null : (fmtCol(c) === 'dd/mm/yyyy' ? aFecha(v) : v); })));
  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
  const L = j => XLSX.utils.encode_col(j), n = filas.length;
  cols.forEach((c, j) => {
    const h = ws[L(j) + fh]; h.s = { fill: { fgColor: { rgb: NAR } }, font: { bold: true, color: { rgb: 'FFFFFF' } }, alignment: { horizontal: 'center', vertical: 'center', wrapText: true } };
    const z = fmtCol(c);
    if (z) for (let r = fh + 1; r <= fh + n; r++) { const x = ws[L(j) + r]; if (x) x.z = z; }
    if (totales.includes(c)) {
      const sum = filas.reduce((a, f) => a + (Number(f[c]) || 0), 0);
      ws[L(j) + ft] = { t: 'n', v: sum, z: z || '#,##0', s: { font: { bold: true }, fill: { fgColor: { rgb: SUA } } } };
    }
  });
  ws['!cols'] = cols.map(c => ({ wch: anchos[c] || Math.min(Math.max(String(c).length + 3, 11), 34), hidden: ocultas.includes(c) }));
  ws['!rows'] = []; ws['!rows'][fh - 1] = { hpt: 32 };
  ws['!autofilter'] = { ref: `A${fh}:${L(cols.length - 1)}${fh + Math.max(n, 1)}` };
  ws['!ref'] = `A1:${L(cols.length - 1)}${fh + Math.max(n, 1)}`;
  ws['!protect'] = { password: 'CR7', autoFilter: false, sort: false, formatColumns: false, formatRows: false, selectLockedCells: false, selectUnlockedCells: false };
  return ws;
}
const etiqueta = (ws, celda, v, s) => { ws[celda] = { t: typeof v === 'number' ? 'n' : 's', v, s }; };
const numSem = () => +(/S(\d+)/.exec(SEM.semana) || [0, 0])[1];
const modoArchivo = () => SEM.estado === 'previo' ? 'Previo' : 'Final';
const sufCuota = () => VISTA !== pagaCon() ? ` - cuota ${VISTA}` : '';
const dns = dn => { const t = String(dn || ''); return t.length === 10 ? t.slice(0, 2) + '****' + t.slice(-4) : t; };




/* ---------- pospago ---------- */
async function cargarPos(nivel) {
  POS = POS || {};
  if (POS[nivel]) return POS[nivel];
  if (POS['_' + nivel]) return POS['_' + nivel];
  return POS['_' + nivel] = cargarPos2(nivel);
}
async function cargarPos2(nivel) {
  $('#estadoPos').textContent = 'Cargando...';
  const out = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('com_pos_lineas').select('*').eq('corte', CORTE.corte).eq('nivel', nivel).range(i, i + 999);
    if (error) throw new Error(error.message);
    out.push(...data); if (data.length < 1000) break;
  }
  $('#estadoPos').textContent = '';
  return POS[nivel] = out;
}
const ESTADO_FACT = v => !v ? '' : `<span class="badge ${/^A pagar/.test(v) ? 'b-ok' : v === 'Pagada' ? 'b-gr' : v === 'Espera proforma' ? 'b-am' : /no elegida/.test(v) ? 'b-az' : v === 'Excluida' ? 'b-no' : 'b-gr'}">${esc(v)}</span>`;
function cardsPos() {
  const t = CORTE.totales || {}, e = t.espera_proforma || {};
  $('#cards').innerHTML = [
    ['Pospago a pagar ' + (CORTE.semana_pago || ''), dinero(t.total), `${entero(t.promotores)} promotores · ${entero(t.dn_a_pagar)} DN`, 'nar'],
    ['Facturas promotor', dinero(t.facturas_promotor), 'factura 1, 2 y 3 pagadas en proforma', ''],
    ['Temm pospago', dinero(t.temm), '1.3% del PVP pagado en proforma (desde Nov sin condición de alcance)', ''],
    ['Supervisores', dinero(t.supervisor), '', ''], ['Gerentes', dinero(t.gerente), '', ''],
    ['Espera proforma', dinero((e.P || 0) + (e.S || 0) + (e.G || 0)), 'el cliente pagó; Telefónica aún no la trae', 'ambar'],
  ].map(([l, v, s, c]) => `<div class="card"><div class="lbl">${l}</div><div class="val ${c}">${v}</div><div class="sub">${s}</div></div>`).join('');
}
async function pPosResumen() {
  cardsPos();
  const t = CORTE.totales || {}, otras = t.otras_proformas || [], d = document.createElement('div');
  d.innerHTML = `<p class="note" style="margin-top:0">Pago de pospago de la semana <b>${esc(CORTE.semana_pago || CORTE.corte)}</b> con lo que nos pagaron en las proformas de <b>${esc(mesesTxt(CORTE))}</b> · calculado ${esc(CORTE.generado)} · publicado ${fecha(CORTE.publicado_en)}${CORTE.estado === 'previo' ? ' · <b class="ambar">PREVIO</b>' : ''}</p>
    <h3>Reglas</h3><p class="note">Cada factura (1 a 3) se paga cuando ya viene pagada en la proforma mensual de pospago (mes vencido). Tarifa promotor / supervisor / gerente: factura 1 = 45 / 11 / 8, factura 2 = 78 / 4 / 2, factura 3 = 89 / 30 / 21.
    El Temm pospago se paga solo al promotor: 1.3% del PVP de la proforma, si ya viene pagado en la proforma. Desde la proforma de noviembre se paga aunque la tienda no llegue a su cuota Temm y aunque el cliente no haya pagado la factura; en septiembre y octubre pedía 90% o más de alcance Temm. El incentivo 100% Porta ya no existe.</p>
    <h3>Pendiente en proformas que no entran en este pago</h3>
    <div class="tablewrap" style="max-height:none"><table><thead><tr><th>Proforma</th><th>Promotor</th><th>Supervisor</th><th>Gerente</th></tr></thead><tbody>
    ${otras.length ? otras.map(o => `<tr><td>${esc(o.proforma)}</td><td class="num">${dinero(o.P)}</td><td class="num">${dinero(o.S)}</td><td class="num">${dinero(o.G)}</td></tr>`).join('') : '<tr><td colspan="4">Nada pendiente.</td></tr>'}
    </tbody></table></div>`;
  return d;
}
async function pPosNivel(nivel) {
  cardsPos();
  const filas = await cargarPos(nivel), temm = nivel === 'promotor';
  const cols = [{ k: 'dn', t: 'DN' }, { k: 'tipo', t: 'Tipo' }, { k: 'usuario', t: 'Usuario' }, { k: 'nombre', t: 'Promotor' }, { k: 'tienda', t: 'Tienda' },
    { k: 'semana_alta', t: 'Semana alta' }, { k: 'supervisor', t: 'Supervisor' }, { k: 'gerente', t: 'Gerente' },
    { k: 'f1', t: 'Factura 1', html: f => ESTADO_FACT(f.f1) }, { k: 'c1', t: 'Comisión F1', tipo: '$' },
    { k: 'f2', t: 'Factura 2', html: f => ESTADO_FACT(f.f2) }, { k: 'c2', t: 'Comisión F2', tipo: '$' },
    { k: 'f3', t: 'Factura 3', html: f => ESTADO_FACT(f.f3) }, { k: 'c3', t: 'Comisión F3', tipo: '$' }];
  if (temm) cols.push({ k: 'temm', t: 'Comisión Temm', tipo: '$' });
  cols.push({ k: 'total', t: 'Total', tipo: '$' });
  const conPago = filas.filter(f => (f.total || 0) > 0);
  const t = tabla({ filas: conPago, filtros: ['tipo', 'f1', 'f2', 'f3', nivel === 'gerente' ? 'gerente' : 'supervisor'], exportar: 'Pospago ' + nivel, cols,
    extra: `<label class="note"><input type="checkbox" class="todosDN"> Ver todos los DN (también sin pago)</label>`,
    nota: `Un renglón por DN con lo que se paga de cada factura${temm ? ' y el Temm pospago' : ' (sin Temm)'}. "A pagar": Telefónica ya la pagó en la proforma de este pago. "Espera proforma": el cliente pagó y Telefónica aún no la trae.` });
  t.querySelector('.todosDN').onchange = async e => { const nuevo = await (async () => { const x = tabla({ filas: e.target.checked ? filas : conPago, filtros: ['tipo', 'f1', 'f2', 'f3', nivel === 'gerente' ? 'gerente' : 'supervisor'], exportar: 'Pospago ' + nivel, cols, nota: '' }); return x; })(); t.replaceWith(nuevo); nuevo.classList.add('panel'); };
  return t;
}
const COLS_DES = ['ID PDV', 'Nombre PDV', 'Usuario', 'Nombre Usuario', 'Rol de usuario', 'Cadena', 'Region', 'Gerente', 'Supervisor', 'DN', 'DNS', 'FACTURA',
  'DES_CICLO', 'FECHA_ALTA', 'Sem Alta', 'COD_CUENTA', 'FECHA_EMISION', 'FECHA_PAGO', 'CANAL_PAGO', 'MONTO_FACTURA', 'SALDO_PENDIENTE', 'ESTATUS_FACTURA',
  'PLAN', 'FECHA_VENCIMIENTO', 'NUM_FACT', 'ESTATUS', 'FECHA_EXPORTADO', 'FECHA_BAJA', 'TERRITORIO_PV', 'PLAZA_PV', 'CVE_ABONADO_TEMM', 'Producto Registro',
  'Monto Recarga', 'Costo Equipo', 'Fecha registro', 'DES_FORMA_PAGO', 'Pagado Proforma', 'Comision F1', 'Comision F2', 'Comision F3', 'Comision Temm-Pos', 'Comision Total'];
const COLS_RES = ['ID PDV', 'Nombre PDV', 'Usuario', 'Nombre Usuario', 'Rol de usuario', 'Cadena', 'Region', 'Gerente', 'Supervisor', 'DN', 'DNS', 'FACTURA',
  'DES_CICLO', 'FECHA_ALTA', 'Sem Alta', 'COD_CUENTA', 'PLAN', 'ESTATUS', 'FECHA_EXPORTADO', 'FECHA_BAJA', 'TERRITORIO_PV', 'PLAZA_PV', 'CVE_ABONADO_TEMM',
  'Producto Registro', 'Monto Recarga', 'Costo Equipo', 'Fecha registro', 'DES_FORMA_PAGO', 'Pagado Proforma', 'Comision F1', 'Comision F2', 'Comision F3',
  'Comision Temm-Pos', 'Comision Total'];
function resumenDN(filas) {       // una fila por DN: datos de su última factura y lo de todas sus facturas junto
  const g = new Map();
  filas.slice().sort((a, b) => (a.NUM_FACT || 0) - (b.NUM_FACT || 0)).forEach(f => { if (!g.has(f.DN)) g.set(f.DN, []); g.get(f.DN).push(f); });
  const une = (fs, k) => fs.map(f => f[k]).filter(x => x).join(' - ');
  const junta = lista => { let ant = null; return lista.map(x => { const [mes, fa] = x.split(' = '); const o = mes === ant ? fa : x; ant = mes; return o; }).join(' - '); };
  return [...g.values()].map(fs => Object.assign({}, fs[fs.length - 1], {
    'Pagado Proforma': junta(fs.map(f => f['Pagado Proforma']).filter(x => x)),
    'Comision F1': une(fs, 'Comision F1'), 'Comision F2': une(fs, 'Comision F2'), 'Comision F3': une(fs, 'Comision F3'),
    'Comision Temm-Pos': une(fs, 'Comision Temm-Pos'),
    'Comision Total': Math.round(fs.reduce((a, f) => a + (f['Comision Total'] || 0), 0) * 100) / 100,
    _hoy: Math.round(fs.reduce((a, f) => a + (f._hoy || 0), 0) * 100) / 100 }));
}
function layoutsPos(P, S, G) {
  const r2 = v => Math.round(v * 100) / 100;
  const agrupa = (filas, clave, extra) => { const m = new Map(); filas.filter(f => (f.total || 0) > 0).forEach(f => { const k = f[clave] || '(sin dato)'; const x = m.get(k) || extra(f, k); x.dn++; x.total += f.total; if (x.temm != null) { x.temm += f.temm || 0; } m.set(k, x); }); return [...m.values()].map(x => Object.assign(x, { total: r2(x.total) }, x.temm != null ? { temm: r2(x.temm), facturas: r2(x.total - x.temm) } : {})).sort((a, b) => b.total - a.total); };
  return { lp: agrupa(P, 'usuario', (f, k) => ({ usuario: k, nombre: f.nombre, dn: 0, temm: 0, total: 0 })),
    ls: agrupa(S, 'supervisor', (f, k) => ({ nombre: k, dn: 0, total: 0 })), lg: agrupa(G, 'gerente', (f, k) => ({ nombre: k, dn: 0, total: 0 })) };
}
async function excelPagoCompleto() {
  if (!CORTE) return;
  const sem = CORTE.semana_pago || CORTE.corte, t = CORTE.totales || {};
  $('#estadoPos').textContent = 'Armando Excel...';
  const [P, S, G, T, D, PP] = await Promise.all(['promotor', 'supervisor', 'gerente', 'temm', 'desglose', 'pendiente'].map(cargarPos));
  const plano = x => Object.assign({ DN: x.dn }, x.datos || {});
  const des = D.map(plano), hoy = new Set(des.filter(f => (f._hoy || 0) > 0).map(f => f.DN));
  const desHoy = des.filter(f => hoy.has(f.DN)), res = resumenDN(desHoy);
  const pago = 'Pago ' + sem;
  const hoja = (cols, filas, f = r => cols.map(c => r[c] ?? '')) => XLSX.utils.aoa_to_sheet([cols, ...filas.map(f)]);
  const conPago = (cols, filas) => hoja([...cols, pago], filas, r => [...cols.map(c => r[c] ?? ''), r._hoy || 0]);
  const L = layoutsPos(P, S, G);
  const nivel = (filas, temm) => hoja(['DN', 'Tipo', 'Usuario', 'Promotor', 'Tienda', 'Semana alta', 'Supervisor', 'Gerente', 'Factura 1', 'Comisión F1', 'Factura 2', 'Comisión F2', 'Factura 3', 'Comisión F3', ...(temm ? ['Comisión Temm'] : []), 'Total'],
    filas.filter(f => (f.total || 0) > 0), f => [f.dn, f.tipo, f.usuario, f.nombre, f.tienda, f.semana_alta, f.supervisor, f.gerente, f.f1, f.c1, f.f2, f.c2, f.f3, f.c3, ...(temm ? [f.temm] : []), f.total]);
  const wb = XLSX.utils.book_new();
  const add = (n, ws) => XLSX.utils.book_append_sheet(wb, ws, n);
  add('Resumen', XLSX.utils.aoa_to_sheet([['Concepto', 'Valor'], ['Semana de pago', sem], ['Proformas (mes) que se pagan', mesesTxt(CORTE)],
    ['Facturas promotor', t.facturas_promotor], ['Temm pospago (1.3% PVP)', t.temm], ['Supervisores', t.supervisor], ['Gerentes', t.gerente], ['TOTAL', t.total],
    ['Promotores', t.promotores], ['DN', t.dn_a_pagar], ['Calculado', CORTE.generado]]));
  add('Pendiente pago proforma', hoja(['ID PDV', 'Nombre PDV', 'Usuario', 'Nombre Usuario', 'Gerente', 'Supervisor', 'DN', 'DNS', 'FECHA_ALTA', 'Sem Alta', 'Fecha registro', 'Factura',
    'Fecha pago cliente', 'Mes pago cliente', 'Proforma esperada', 'Estado', 'Comision promotor', 'Pagado a promotor', 'Pago manual'], PP.map(plano)));
  add('Resumen DN', conPago(COLS_RES, res));
  add('Desglose promotores', conPago(COLS_DES, desHoy));
  add('Layout Promotor', hoja(['Usuario', 'Nombre', 'Comisión facturas', 'Comisión Temm', 'Total'], L.lp, r => [r.usuario, r.nombre, r.facturas, r.temm, r.total]));
  add('Layout Supervisor', hoja(['Supervisor', 'DN', 'Comisión'], L.ls, r => [r.nombre, r.dn, r.total]));
  add('Layout Gerente', hoja(['Gerente', 'DN', 'Comisión'], L.lg, r => [r.nombre, r.dn, r.total]));
  add('Desglose Promotor', nivel(P, true)); add('Desglose Supervisor', nivel(S, false)); add('Desglose Gerente', nivel(G, false));
  add('Temm pospago', hoja(['DN', 'Proforma', 'Semana venta', 'Tienda', 'Usuario', 'Promotor', 'Gerente', 'PVP', 'Temm nat. tienda', 'Cuota Temm', '% Alcance Temm', 'Paga', 'Comisión Temm'],
    T.map(plano), r => [r.DN, r.proforma, r.semana_alta, r.tienda, r.usuario, r.nombre, r.gerente, r.pvp, r.temm_naturales, r.cuota_temm, r.alcance_temm, r.paga, r.temm]));
  XLSX.writeFile(wb, `Pospago ${sem} (${mesesTxt(CORTE).replace(/, /g, '-')}).xlsx`);
  $('#estadoPos').textContent = '';
}
async function pPosDesglose(porDN) {
  cardsPos();
  let todas = (await cargarPos('desglose')).map(x => Object.assign({ DN: x.dn }, x.datos || {}));
  if (porDN) todas = resumenDN(todas);
  const hoy = new Set(todas.filter(f => (f._hoy || 0) > 0).map(f => f.DN));
  const sem = CORTE.semana_pago || CORTE.corte;
  const cols = (porDN ? COLS_RES : COLS_DES).map(k => ({ k, t: k, tipo: /^FECHA|Fecha registro/.test(k) ? 'f' : k === 'Comision Total' || k === 'MONTO_FACTURA' || k === 'SALDO_PENDIENTE' ? '$' : '' }));
  cols.push({ k: '_hoy', t: 'Pago ' + sem, tipo: '$' });   // solo lo de esta semana: su suma = layout de promotores
  const d = document.createElement('div');
  d.innerHTML = `<div class="toolbar"><label class="note"><input type="radio" name="vdes" value="hoy" checked> Solo lo que se paga en ${esc(sem)} (${entero(hoy.size)} DN)</label>
    <label class="note"><input type="radio" name="vdes" value="todo"> Todo el detalle (${entero(new Set(todas.map(f => f.DN)).size)} DN)</label></div>`;
  const pinta = modo => {
    const filas = modo === 'hoy' ? todas.filter(f => hoy.has(f.DN)) : todas;
    const t = tabla({ filas, cols, filtros: ['Gerente', 'Supervisor', 'Usuario', 'Sem Alta'], exportar: (porDN ? 'Resumen DN pospago' : 'Desglose pospago') + (modo === 'hoy' ? '' : ' completo'),
      nota: porDN ? 'Una fila por DN: estructura, alta, registro y lo que se ha pagado de cada factura y del Temm.' : 'Un renglón por factura (1 a 3) de cada alta. "Pagado Proforma" = en qué mes nos pagó Telefónica esa factura; "Comision F1/F2/F3" = en qué semana se pagó o se paga al promotor; el Temm va en el renglón de la factura 1. "DNS" es el DN con asteriscos para compartir con promotores.' });
    const viejo = d.querySelector('.tdes'); t.classList.add('tdes'); viejo ? viejo.replaceWith(t) : d.appendChild(t);
  };
  d.querySelectorAll('input[name=vdes]').forEach(r => r.onchange = () => pinta(r.value));
  pinta('hoy');
  return d;
}
async function pPosPendiente() {
  const f = (await cargarPos('pendiente')).map(x => Object.assign({ DN: x.dn }, x.datos || {}));
  const rec = f.filter(x => /reclamar/.test(x.Estado || ''));
  $('#cards').innerHTML = [['Reclamar a Telefónica', entero(rec.length), `facturas · ${dinero(rec.reduce((a, x) => a + (x['Comision promotor'] || 0), 0))} de comisión a promotor`, 'mal'],
    ['Por llegar', entero(f.length - rec.length), 'facturas que llegan en la siguiente proforma', 'ambar']]
    .map(([l, v, s, c]) => `<div class="card"><div class="lbl">${l}</div><div class="val ${c}">${v}</div><div class="sub">${s}</div></div>`).join('');
  const cols = ['ID PDV', 'Nombre PDV', 'Usuario', 'Nombre Usuario', 'Gerente', 'Supervisor', 'DN', 'DNS', 'FECHA_ALTA', 'Sem Alta', 'Fecha registro', 'Factura',
    'Fecha pago cliente', 'Mes pago cliente', 'Proforma esperada', 'Estado', 'Comision promotor', 'Pagado a promotor', 'Pago manual']
    .map(k => ({ k, t: k, tipo: /FECHA|Fecha/.test(k) ? 'f' : /Comision|Pagado a/.test(k) ? '$' : '' }));
  return tabla({ filas: f, cols, filtros: ['Estado', 'Proforma esperada', 'Mes pago cliente', 'Gerente', 'Factura'], exportar: 'Pendiente pago proforma',
    nota: 'Facturas (1 a 3) que el cliente ya pagó y que Telefónica no nos ha pagado en ninguna proforma. Telefónica paga la factura 1 de un alta en la proforma del mes siguiente (N1), la 2 dos meses después (N2) y la 3 tres meses después (N3). "No vino: reclamar" = esa proforma ya llegó y no la trajo.' });
}
async function pPosTemm() {
  cardsPos();
  const f = (await cargarPos('temm')).map(x => Object.assign({}, x.datos || {}, x));
  return tabla({ filas: f, filtros: ['paga', 'proforma', 'gerente'], exportar: 'Temm pospago',
    nota: 'Todos los Temm pospago de las proformas desde la S40 y el alcance Temm de su tienda en la semana de la venta.',
    cols: [{ k: 'dn', t: 'DN' }, { k: 'proforma', t: 'Proforma' }, { k: 'semana_alta', t: 'Semana venta' }, { k: 'tienda', t: 'Tienda' }, { k: 'usuario', t: 'Usuario' }, { k: 'nombre', t: 'Promotor' },
      { k: 'gerente', t: 'Gerente' }, { k: 'pvp', t: 'PVP', tipo: '$' }, { k: 'temm_naturales', t: 'Temm nat. tienda', tipo: 'n' }, { k: 'cuota_temm', t: 'Cuota Temm', tipo: 'n' },
      { k: 'alcance_temm', t: '% Alcance Temm', tipo: '%' }, { k: 'paga', t: 'Paga', html: x => x.paga ? `<span class="badge ${x.paga === 'Sí' ? 'b-ok' : 'b-no'}">${esc(x.paga)}</span>` : '' },
      { k: 'temm', t: 'Comisión Temm', tipo: '$' }] });
}
async function pPosLayout() {
  cardsPos();
  const { lp, ls, lg } = layoutsPos(await cargarPos('promotor'), await cargarPos('supervisor'), await cargarPos('gerente'));
  const d = document.createElement('div');
  const sec = (t, el) => { const h = document.createElement('h3'); h.textContent = t; d.appendChild(h); d.appendChild(el); };
  sec('Promotores', tabla({ filas: lp, exportar: 'Layout pospago promotores', cols: [{ k: 'usuario', t: 'Usuario' }, { k: 'nombre', t: 'Nombre' }, { k: 'facturas', t: 'Comisión facturas', tipo: '$' }, { k: 'temm', t: 'Comisión Temm', tipo: '$' }, { k: 'total', t: 'Total', tipo: '$' }] }));
  sec('Supervisores', tabla({ filas: ls, exportar: 'Layout pospago supervisores', cols: [{ k: 'nombre', t: 'Supervisor' }, { k: 'dn', t: 'DN', tipo: 'n' }, { k: 'total', t: 'Comisión', tipo: '$' }] }));
  sec('Gerentes', tabla({ filas: lg, exportar: 'Layout pospago gerentes', cols: [{ k: 'nombre', t: 'Gerente' }, { k: 'dn', t: 'DN', tipo: 'n' }, { k: 'total', t: 'Comisión', tipo: '$' }] }));
  return d;
}
function elegirCorte(c) {
  CORTE = CORTES.find(x => x.corte === c); POS = null;
  if (!CORTE) return;
  $('#corteInfo').innerHTML = `proformas ${esc(mesesTxt(CORTE))} · <span class="badge ${CORTE.estado === 'pagada' ? 'b-ok' : 'b-am'}">${CORTE.estado === 'pagada' ? 'Pagada' : 'Previo'}</span>`;
  $('#posPagado').classList.toggle('oculto', !es('admin', 'nomina') || CORTE.estado === 'pagada');
  $('#sub').textContent = `Pospago · pago ${CORTE.semana_pago || CORTE.corte} · proformas ${mesesTxt(CORTE)}`;
}
async function seccion(s) {
  SEC = s; try { localStorage.setItem('gb_com_portal_sec', s); } catch (e) { }
  document.querySelectorAll('#secciones button').forEach(b => b.classList.toggle('active', b.dataset.s === s));
  $('#barPos').classList.toggle('oculto', s !== 'pos'); $('#barSem').classList.toggle('oculto', s === 'pos');
  $('#admEstado').classList.toggle('oculto', !es('admin') || s === 'oper');
  if (SEM && s !== 'pos') { VISTA = pagaCon(s); pintarCuotaVer(); }
  $('#cards').innerHTML = '';
  if (s === 'pos') elegirCorte(CORTE ? CORTE.corte : (CORTES[0] || {}).corte);
  else if (SEM) $('#sub').textContent = `Semana ${SEM.semana} · ${SEM.rango}`;
  const primera = PESTANAS.find(p => p.sec === s && es(...p.roles));
  await abrirTab(PESTANAS.find(p => p.id === activa && p.sec === s && es(...p.roles)) ? activa : primera.id);
}

/* ---------- arranque ---------- */
function botonPagar() { $('#pagarCon').classList.toggle('oculto', !es('admin') || !SEM || SEC === 'pos' || VISTA === pagaCon() || semCerrada()); $('#pagarCon').textContent = `Pagar ${SEC === 'oper' ? 'operativos' : 'promotores'} con esta cuota`; }
function pintarCuotaVer() {
  $('#cuotaVer').innerHTML = cuotasSem().map(m => `<option value="${m}">${esc(SEC === 'oper' && m === pagaCon('oper') ? txtCuotaOper() : (CUOTAS[m] || m))}${m === pagaCon() ? ' (paga)' : ''}</option>`).join('');
  $('#cuotaVer').value = VISTA; botonPagar();
}
async function elegirSemana(s) {
  SEM = SEMANAS.find(x => x.semana === s); DATOS = {}; VISTA = pagaCon();
  try { localStorage.setItem('gb_com_portal_semana', s); } catch (e) { }
  const [t, c] = ESTADOS_SEM[SEM.estado];
  $('#semInfo').innerHTML = `${esc(SEM.rango)} · <span class="badge ${c}">${t}</span> · promotores con cuota ${esc(CUOTAS[pagaCon('prom')])} · operativos con ${esc(txtCuotaOper())}`;
  pintarCuotaVer();
  $('#lblCuota').classList.toggle('oculto', es('nomina') || cuotasSem().length < 2);
  botonPagar();

  $('#estadoSem').value = SEM.estado;
  $('#sub').textContent = `Semana ${SEM.semana} · ${SEM.rango}`;
  $('#cards').innerHTML = '';
  if (SEC !== 'pos') await abrirTab(PESTANAS.find(p => p.id === activa && p.sec === SEC && es(...p.roles)) ? activa : PESTANAS.find(p => p.sec === SEC).id);
  PEND_AP = { oper: 0, prom: 0 }; contarApoyos().catch(() => {});
  precargarCuotas();
}

async function entrar() {
  const { data: { user } } = await sb.auth.getUser();
  const { data: yo, error: e1 } = await sb.rpc('com_yo');      // admin de RH GB = admin aquí; los demás según com_accesos
  if (e1) throw new Error(e1.message);
  const acc = yo && yo.rol ? yo : null;
  $('#usuario').innerHTML = `<span>${esc(yo?.nombre || user.email.split('@')[0])}${acc ? ' · ' + ROLES[acc.rol] : ''}</span><button id="salir">Salir</button>`;
  $('#salir').onclick = async () => { await sb.auth.signOut(); location.reload(); };
  if (!acc) return ver('sinAcceso');
  YO = acc; ver('portal');
  $('#admEstado').classList.toggle('oculto', YO.rol !== 'admin');
  $('#trab').classList.toggle('oculto', YO.rol !== 'admin');
  const { data, error } = await sb.from('com_semanas').select('*').order('semana', { ascending: false });
  if (error) return setEstado(error.message, true);
  SEMANAS = data;
  const rc = await sb.from('com_pos_cortes').select('*').order('publicado_en', { ascending: false });
  CORTES = rc.data || [];
  $('#corte').innerHTML = CORTES.map(c => `<option value="${esc(c.corte)}">${esc((c.semana_pago || c.corte) + ' (' + mesesTxt(c) + ')')}</option>`).join('');
  $('#posXls').onclick = () => excelPagoCompleto().catch(e => { $('#estadoPos').textContent = e.message; });
  $('#corte').onchange = e => { elegirCorte(e.target.value); abrirTab(activa); };
  $('#posPagado').onclick = async () => {
    if (!CORTE || CORTE.estado === 'pagada') return;
    const t = CORTE.totales || {}, hoy = new Date().toISOString().slice(0, 10);
    const f = prompt(`Marcar como PAGADO el pago ${CORTE.semana_pago || CORTE.corte} (${dinero(t.total)}).\nQueda registrado en el libro de pagos y esas facturas ya no vuelven a salir como pendientes.\n\nFecha de pago (AAAA-MM-DD):`, hoy);
    if (!f) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.trim())) { setEstado('Fecha inválida: usa AAAA-MM-DD', true); return; }
    $('#estadoPos').textContent = 'Registrando...';
    const { data, error } = await sb.rpc('com_pos_marcar_pagado', { p_corte: CORTE.corte, p_fecha: f.trim() });
    if (error) { $('#estadoPos').textContent = error.message; return; }
    CORTE.estado = 'pagada'; elegirCorte(CORTE.corte);
    $('#estadoPos').textContent = `Pago registrado: ${entero(data.lineas)} líneas · P ${dinero(data.totales.P)} · S ${dinero(data.totales.S)} · G ${dinero(data.totales.G)}`;
  };
  document.querySelectorAll('#secciones button').forEach(b => b.onclick = () => seccion(b.dataset.s));
  try { const g = localStorage.getItem('gb_com_portal_sec'); if (['prom', 'oper', 'pos', 'dif'].includes(g)) SEC = g; } catch (e) { }
  if (!SEMANAS.length) { await seccion('pos'); return; }
  $('#semana').innerHTML = SEMANAS.map(s => `<option value="${esc(s.semana)}">${esc(s.semana)} · ${esc(s.rango)}</option>`).join('');
  let g = null; try { g = localStorage.getItem('gb_com_portal_semana'); } catch (e) { }
  const ini = SEMANAS.some(s => s.semana === g) ? g : SEMANAS[0].semana;
  $('#semana').value = ini;
  $('#semana').onchange = e => elegirSemana(e.target.value);
  $('#cuotaVer').onchange = e => { VISTA = e.target.value; botonPagar(); abrirTab(activa); };
  $('#tCalc').onclick = () => pedirTrabajo('publicar');
  $('#pagarCon').onclick = async () => {
    if (SEC === 'oper') {   // operativos: lo mismo que la cuota por producto con los cuatro productos en la cuota vista
      const prod = Object.fromEntries(Object.keys(PROD_OPER).map(k => [k, VISTA]));
      if (!confirm(`¿Pagar OPERATIVOS de la semana ${SEM.semana} con ${CUOTAS[VISTA]} en los cuatro productos?`)) return;
      try { await aplicarMezclaOper(prod); abrirTab(activa); } catch (e) { setEstado(e.message, true); }
      return;
    }
    const c = (SEM.totales.cuotas || {})[VISTA] || {}, oper = SEC === 'oper';
    const monto = oper ? Object.values(c.operativos || {}).reduce((a, v) => a + v, 0) : c.comision_promotores;
    if (!confirm(`¿Pagar ${oper ? 'OPERATIVOS' : 'PROMOTORES'} de la semana ${SEM.semana} con la cuota ${CUOTAS[VISTA]} (${dinero(monto)})? Layout y nómina de ${oper ? 'operativos' : 'promotores'} quedan con esta cuota.`)) return;
    const tf = await totalesFrescos(), cf = (tf.cuotas || {})[VISTA] || c;
    const tot = Object.assign({}, tf, oper ? { operativos: cf.operativos } : { comision_promotores: cf.comision_promotores });
    const cambio = Object.assign({ totales: tot }, oper ? { cuota_oper: VISTA } : { cuota: VISTA });
    const { error } = await sb.from('com_semanas').update(cambio).eq('semana', SEM.semana);
    if (error) { setEstado(error.message, true); return; }
    Object.assign(SEM, cambio); const ds = DATOS; await elegirSemana(SEM.semana); DATOS = ds; setEstado(`${oper ? 'Operativos' : 'Promotores'} se pagan ahora con ${CUOTAS[VISTA]}`);
  };
  $('#estadoSem').onchange = async e => {
    const nuevo = e.target.value;
    if (!confirm(`¿Marcar la semana ${SEM.semana} como ${ESTADOS_SEM[nuevo][0]}?`)) { e.target.value = SEM.estado; return; }
    const { error } = await sb.from('com_semanas').update({ estado: nuevo }).eq('semana', SEM.semana);
    if (error) { setEstado(error.message, true); e.target.value = SEM.estado; return; }
    SEM.estado = nuevo; elegirSemana(SEM.semana);
  };
  SEM = SEMANAS.find(x => x.semana === ini);
  await elegirSemana(ini);
  if (SEC !== 'prom') await seccion(SEC); else document.querySelectorAll('#secciones button').forEach(b => b.classList.toggle('active', b.dataset.s === 'prom'));
}

/* ---------- pedidos de cálculo al trabajador (cola com_trabajos; corre en el PC) ---------- */
const semCerrada = (s = SEM) => ['final', 'pagada'].includes((s || {}).estado);   // final o pagada: no se recalcula ni se mueven apoyos
async function pedirTrabajo(tipo, semana, mensaje) {
  const s = semana || ($('#semNueva').value.trim().toUpperCase()) || (SEM && SEM.semana);
  const ya = SEMANAS.find(x => x.semana === s);
  if (ya && semCerrada(ya)) return setEstado(`${s} está en estado ${ya.estado}: no se recalcula. Regrésala a previo si de verdad hay que cambiarla.`, true);
  if (!/^\d{2}-S\d{2}$/.test(s || '')) return setEstado('Semana inválida: usa el formato 26-S46', true);
  if (tipo === 'publicar' && mensaje !== 'sin_apoyos' && !confirm(`¿Calcular ${s} y dejarla en el portal? Calcula con las dos cuotas y aplica los apoyos aprobados (unos minutos). Si ya estaba, la reemplaza; conserva cuotas de pago y estado.`)) return;
  if (mensaje === 'sin_apoyos' && !confirm(`¿Quitar TODOS los apoyos del pago de ${s}? Se republica sin apoyos de tienda ni de operativos; las aprobaciones se quedan y puedes volver a aplicarlas.`)) return;
  const { data, error } = await sb.from('com_trabajos').insert({ tipo, semana: s, pedido_por: YO.nombre || '', mensaje: mensaje || null }).select().single();
  if (error) return setEstado(error.message, true);
  seguirTrabajo(data.id, tipo, s);
}
function seguirTrabajo(id, tipo, s) {
  setEstado(`${tipo} ${s}: pedido. Espera a que el trabajador lo tome...`);
  const t = setInterval(async () => {
    const { data } = await sb.from('com_trabajos').select('*').eq('id', id).single();
    if (!data) return;
    if (data.estado === 'pendiente') return setEstado(`${tipo} ${s}: esperando al trabajador (¿está corriendo en el PC?)...`);
    if (data.estado === 'en_proceso') return setEstado(`${tipo} ${s}: en proceso...`);
    clearInterval(t);
    if (data.estado === 'listo') { setEstado(`${tipo} ${s} listo: ${data.mensaje}. Recargando...`); setTimeout(() => location.reload(), 2000); }
    else setEstado(`Error en ${tipo} ${s}: ${data.mensaje}`, true);
  }, 5000);
}

(async () => {
  $('#logo').src = window.GB_LOGO || '';
  sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true } });
  $('#fLogin').onsubmit = async e => {
    e.preventDefault(); $('#lErr').textContent = '';
    const u = $('#lUser').value, email = u.includes('@') ? u : u.trim().toLowerCase() + CFG.dominio;
    const { error } = await sb.auth.signInWithPassword({ email, password: $('#lPass').value });
    if (error) { $('#lErr').textContent = 'Usuario o contraseña incorrectos'; return; }
    $('#lPass').value = ''; entrar().catch(x => setEstado(x.message, true));
  };
  const { data } = await sb.auth.getSession();
  if (data.session) entrar().catch(x => setEstado(x.message, true)); else ver('login');
})();
