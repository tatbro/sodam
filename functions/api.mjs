import { getStore } from '@netlify/blobs';
import crypto from 'node:crypto';

const store = getStore('sodam-yeojeong');

const initial = {
  interval: 30,
  tableCount: 0,
  perTable: 4,
  participants: [],
  groups: [],
  running: false,
  endsAt: null,
  revision: 1,
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });

async function read() {
  const saved = await store.get('state', { type: 'json' });
  return saved ? { ...initial, ...saved } : { ...initial };
}

async function write(s) {
  s.revision = (s.revision || 0) + 1;
  await store.setJSON('state', s);
  return s;
}

function tokenFor(password) {
  return crypto
    .createHmac('sha256', process.env.ADMIN_PASSWORD || '')
    .update(String(password) + '|sodam-admin')
    .digest('hex');
}

function authorized(req) {
  const secret = process.env.ADMIN_PASSWORD || '';
  if (!secret) return false;
  const h = req.headers.get('authorization') || '';
  const got = h.replace(/^Bearer\s+/i, '').trim();
  const expected = tokenFor(secret);
  if (!got || got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function makeGroups(names, tableCount = 0, perTable = 4) {
  const mixed = shuffle(names);
  const groups = [];
  if (!mixed.length) return groups;

  const fixedTables =
    Number.isInteger(Number(tableCount)) && Number(tableCount) >= 1
      ? Number(tableCount)
      : 0;
  const cap =
    Number.isInteger(Number(perTable)) && Number(perTable) >= 1
      ? Number(perTable)
      : 4;

  if (fixedTables > 0) {
    const buckets = Array.from({ length: fixedTables }, () => []);
    mixed.forEach((person, idx) => {
      buckets[idx % fixedTables].push(person);
    });
    for (let i = 0; i < fixedTables; i++) {
      groups.push({
        name: `${i + 1}번 테이블`,
        members: buckets[i],
      });
    }
    return groups;
  }

  for (let i = 0; i < mixed.length; i += cap) {
    groups.push({
      name: `${groups.length + 1}번 테이블`,
      members: mixed.slice(i, i + cap),
    });
  }
  return groups;
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    const routeParam = url.searchParams.get('route');
    const path = routeParam
      ? '/' + routeParam.replace(/^\/+/, '')
      : url.pathname.replace(/^\/\.netlify\/functions\/api/, '').replace(/^\/api/, '') || '/';

    if (path === '/state' && req.method === 'GET') {
      let s = await read();
      if (s.running && s.endsAt && Date.now() >= s.endsAt && s.participants.length > 0) {
        s.groups = makeGroups(s.participants, s.tableCount, s.perTable);
        s.endsAt = Date.now() + s.interval * 60000;
        s = await write(s);
      }
      return json(s);
    }

    if (path === '/login' && req.method === 'POST') {
      if (!process.env.ADMIN_PASSWORD) {
        return json(
          { error: 'Netlify 환경변수 ADMIN_PASSWORD를 먼저 설정해 주세요.' },
          503
        );
      }
      const body = await req.json().catch(() => ({}));
      const password = String(body.password || '');
      const a = Buffer.from(password);
      const b = Buffer.from(process.env.ADMIN_PASSWORD);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return json({ error: '비밀번호가 올바르지 않습니다.' }, 401);
      }
      return json({ token: tokenFor(password) });
    }

    if (!authorized(req)) {
      return json(
        { error: '운영자 인증이 필요합니다. 다시 로그인해 주세요.' },
        401
      );
    }

    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    let s = await read();

    if (path === '/interval') {
      const n = Number(body.interval);
      if (!Number.isInteger(n) || n < 1 || n > 600) {
        return json({ error: '간격은 1~600분 사이로 입력해 주세요.' }, 400);
      }
      s.interval = n;
      if (s.running) {
        s.endsAt = Date.now() + n * 60000;
      }
    } else if (path === '/layout') {
      const rawCount = body.tableCount;
      const rawPer = body.perTable;

      let nextCount = 0;
      if (rawCount !== undefined && rawCount !== null && String(rawCount).trim() !== '') {
        nextCount = Number(rawCount);
        if (!Number.isInteger(nextCount) || nextCount < 1 || nextCount > 100) {
          return json({ error: '테이블 개수는 1~100 사이로 입력하거나 비워 주세요.' }, 400);
        }
      }

      const nextPer = Number(rawPer);
      if (!Number.isInteger(nextPer) || nextPer < 1 || nextPer > 50) {
        return json({ error: '테이블당 인원은 1~50명 사이로 입력해 주세요.' }, 400);
      }

      s.tableCount = nextCount;
      s.perTable = nextPer;

      if (s.participants.length > 0) {
        s.groups = makeGroups(s.participants, s.tableCount, s.perTable);
      }
    } else if (path === '/start') {
      if (!s.participants.length) {
        return json({ error: '먼저 참석자 이름을 추가해 주세요.' }, 400);
      }
      if (!s.groups.length) {
        s.groups = makeGroups(s.participants, s.tableCount, s.perTable);
      }
      s.running = true;
      s.endsAt = Date.now() + s.interval * 60000;
    } else if (path === '/participant/add') {
      const name = String(body.name || '').trim().slice(0, 40);
      if (!name) {
        return json({ error: '참석자 이름을 입력해 주세요.' }, 400);
      }
      if (s.participants.includes(name)) {
        return json({ error: '이미 등록된 이름입니다.' }, 400);
      }
      s.participants.push(name);
    } else if (path === '/participant/remove') {
      const idx = Number(body.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= s.participants.length) {
        return json({ error: '삭제할 참석자를 찾을 수 없습니다.' }, 400);
      }
      s.participants.splice(idx, 1);
    } else if (path === '/participants/clear') {
      s.participants = [];
      s.groups = [];
      s.running = false;
      s.endsAt = null;
    } else if (path === '/shuffle') {
      if (!s.participants.length) {
        return json({ error: '먼저 참석자 이름을 추가해 주세요.' }, 400);
      }
      s.groups = makeGroups(s.participants, s.tableCount, s.perTable);
      s.running = true;
      s.endsAt = Date.now() + s.interval * 60000;
    } else {
      return json({ error: '지원하지 않는 요청입니다.' }, 404);
    }

    return json(await write(s));
  } catch (err) {
    return json(
      { error: err?.message || '서버 처리 중 오류가 발생했습니다.' },
      500
    );
  }
};
