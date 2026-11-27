// Подставной сервер Kaspi Магазин API для автотестов.
// Формат ответов повторяет официальную документацию (guide.kaspi.kz, разделы
// «Получение списка заказов», «Состав заказа», «Смена статуса»).
//
//   node kaspi-mock.mjs [порт]          — по умолчанию 18471
//   GET  /__log    — какие смены статуса прислала 1С
//   POST /__reset  — очистить журнал
import http from 'node:http';

const PORT = Number(process.argv[2] || 18471);
const TOKEN = 'test-token';
const BASE = '/shop/api/v2';
const DAY = 24 * 3600 * 1000;
const ms = (iso) => Date.parse(iso);

// Тестовые заказы. Даты — время Алматы (UTC+5).
const ORDERS = [
  { id: 'o-1001', code: '1001', created: ms('2026-03-02T12:00:00+05:00'), customer: 'c-1', entries: [{ id: 'e-1', mp: 'mp-1', sku: 'KETTLE01', name: 'Чайник 1,7 л', qty: 2, price: 4500 }] },
  { id: 'o-1004', code: '1004', created: ms('2026-03-05T09:30:00+05:00'), customer: 'c-2', entries: [{ id: 'e-4', mp: 'mp-2', sku: 'LAMP02', name: 'Настольная лампа', qty: 3, price: 7000 }] },
  { id: 'o-1002', code: '1002', created: ms('2026-03-16T18:10:00+05:00'), customer: 'c-1', entries: [{ id: 'e-2', mp: 'mp-9', sku: 'UNKNOWN99', name: 'Товар, которого нет в 1С', qty: 1, price: 1000 }] },
  { id: 'o-1003', code: '1003', created: ms('2026-04-10T10:00:00+05:00'), customer: 'c-2', entries: [{ id: 'e-3', mp: 'mp-1', sku: 'KETTLE01', name: 'Чайник 1,7 л', qty: 1, price: 4500 }] },
];
const CUSTOMERS = {
  'c-1': { firstName: 'Тест', lastName: 'Покупатель', cellPhone: '7000000001' },
  'c-2': { firstName: 'Второй', lastName: 'Покупатель', cellPhone: '7000000002' },
};

const log = [];
const entryById = Object.fromEntries(ORDERS.flatMap((o) => o.entries.map((e) => [e.id, e])));
const entryByMp = Object.fromEntries(ORDERS.flatMap((o) => o.entries.map((e) => [e.mp, e])));
const total = (o) => o.entries.reduce((s, e) => s + e.qty * e.price, 0);

const orderJson = (o) => ({
  type: 'orders', id: o.id,
  attributes: {
    code: o.code, totalPrice: total(o), paymentMode: 'PAY_WITH_CREDIT',
    creationDate: o.created, approvedByBankDate: o.created + 60000,
    deliveryCostForSeller: 0, isKaspiDelivery: false, deliveryMode: 'DELIVERY_PICKUP',
    signatureRequired: false, preOrder: false, pickupPointId: 'merchant_PP1',
    state: 'NEW', status: o.status || 'APPROVED_BY_BANK',
    customer: { id: o.customer, name: null, firstName: CUSTOMERS[o.customer].firstName, lastName: CUSTOMERS[o.customer].lastName },
    deliveryCost: 0, isImeiRequired: false,
  },
  relationships: {
    user: { data: { type: 'customers', id: o.customer } },
    entries: { links: { related: `${BASE}/orders/${o.id}/entries` } },
  },
  links: { self: `${BASE}/orders/${o.id}` },
});

function send(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/vnd.api+json; charset=utf-8' });
  res.end(JSON.stringify(body));
}
const error = (res, code, title) => send(res, code, { errors: [{ status: String(code), title }] });

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (url.pathname === '/__log') return send(res, 200, log);
    if (url.pathname === '/__reset') { log.length = 0; ORDERS.forEach((o) => delete o.status); return send(res, 200, { ok: true }); }
    if (req.headers['x-auth-token'] !== TOKEN) return error(res, 401, 'Unauthorized');
    const p = url.pathname.replace(BASE, '');
    const q = url.searchParams;

    // GET /orders — список заказов
    if (req.method === 'GET' && p === '/orders') {
      const ge = Number(q.get('filter[orders][creationDate][$ge]'));
      const le = Number(q.get('filter[orders][creationDate][$le]'));
      const state = q.get('filter[orders][state]');
      if (!state || !ge || !le) return error(res, 400, 'state and creationDate are required');
      if (le - ge > 14 * DAY) return error(res, 400, 'Period must not exceed 14 days');
      const size = Math.min(Number(q.get('page[size]') || 20), 100);
      const page = Number(q.get('page[number]') || 0);
      const found = ORDERS.filter((o) => o.created >= ge && o.created <= le && state === 'NEW');
      const slice = found.slice(page * size, page * size + size);
      const included = q.get('include[orders]') === 'user'
        ? [...new Set(slice.map((o) => o.customer))].map((id) => ({ type: 'customers', id, attributes: CUSTOMERS[id] }))
        : [];
      return send(res, 200, { data: slice.map(orderJson), included, meta: { pageCount: Math.ceil(found.length / size), totalCount: found.length } });
    }

    // GET /orders/{id}/entries — состав заказа
    let m;
    if (req.method === 'GET' && (m = p.match(/^\/orders\/([^/]+)\/entries$/))) {
      const o = ORDERS.find((x) => x.id === m[1]);
      if (!o) return error(res, 404, 'Order not found');
      return send(res, 200, {
        data: o.entries.map((e, i) => ({
          type: 'orderentries', id: e.id,
          attributes: { unitType: 'PIECES', quantity: e.qty, totalPrice: e.qty * e.price, entryNumber: i, category: { code: 'Master - Test', title: 'Тест' }, deliveryCost: 0, basePrice: e.price, isImeiRequired: false },
          relationships: { product: { data: { type: 'masterproducts', id: e.mp } } },
        })),
        included: [],
      });
    }
    // GET /orderentries/{id}/product — карточка товара Kaspi
    if (req.method === 'GET' && (m = p.match(/^\/orderentries\/([^/]+)\/product$/))) {
      const e = entryById[m[1]];
      if (!e) return error(res, 404, 'Entry not found');
      return send(res, 200, { data: { type: 'masterproducts', id: e.mp, attributes: { code: 'KZ' + e.mp, name: e.name, category: 'Тест' } } });
    }
    // GET /masterproducts/{id}/merchantProduct — SKU продавца
    if (req.method === 'GET' && (m = p.match(/^\/masterproducts\/([^/]+)\/merchantProduct$/))) {
      const e = entryByMp[m[1]];
      if (!e) return error(res, 404, 'Product not found');
      return send(res, 200, { data: { type: 'merchantproducts', id: 'mp' + e.sku, attributes: { code: e.sku, name: e.name } } });
    }
    // POST /orders — смена статуса
    if (req.method === 'POST' && p === '/orders') {
      let json;
      try { json = JSON.parse(body); } catch { return error(res, 400, 'Bad JSON'); }
      const d = json && json.data;
      const o = d && ORDERS.find((x) => x.id === d.id);
      if (!o || !d.attributes || d.attributes.code !== o.code) return error(res, 400, 'Unknown order');
      o.status = d.attributes.status;
      log.push({ id: d.id, code: d.attributes.code, status: d.attributes.status });
      return send(res, 200, { data: { type: 'orders', id: o.id, attributes: { code: o.code, status: o.status } } });
    }
    return error(res, 404, 'Not found');
  });
}).listen(PORT, '127.0.0.1', () => console.log(`kaspi-mock on http://127.0.0.1:${PORT}${BASE}`));
