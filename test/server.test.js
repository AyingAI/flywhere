const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, estimatedSegmentFeeForDistance, parseMaskedHotelPrice, annotateDeals, upcomingWeekends, isOpenCodeUrl, enrichAiCandidates, ruleBasedAdvice, normalizeAiAdvice, selectAiCandidates, anchorAdvice, isChronologicallyValidRoundTrip, sliceDateRange, isDomesticDestination, resolveWeatherForTrip } = require('../server');

test('saved credentials are restricted to the configured AI endpoint', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-security-'));
  const key = 'local-test-placeholder';
  const requests = [];
  const provider = http.createServer((request, response) => {
    requests.push({ url: request.url, authorized: request.headers.authorization === `Bearer ${key}` });
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ data: [{ id: 'example-model' }] }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'), AI_BASE_URL: providerUrl, AI_API_KEY: key }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const post = (path, body) => fetch(url + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify(body)
    });
    assert.equal((await post('/api/models', { baseUrl: providerUrl + '/v1/', useSavedKey: true })).status, 200);
    assert.equal((await post('/api/models', { baseUrl: providerUrl + '/other', useSavedKey: true })).status, 400);
    assert.deepEqual(requests, [{ url: '/v1/models', authorized: true }]);
    const settings = await post('/api/settings', { aiBaseUrl: providerUrl + '/other' });
    const body = await settings.text();
    assert.equal(settings.status, 200);
    assert.equal(JSON.parse(body).hasAiApiKey, false);
    assert.equal(body.includes(key), false);
    const crossSite = await fetch(url + '/api/settings', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(crossSite.status, 403);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('desktop FlyAI runner is used for searches', async () => {
  const calls = [];
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async request => {
      calls.push(request);
      return { data: { itemList: [] } };
    }
  });

  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        origin: '广州',
        destination: '上海',
        trip: 'oneway',
        depDate: '2026-09-16',
        outTimeStart: '06:00',
        outTimeEnd: '23:00'
      })
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.results, []);
    assert.equal(calls.length, 4);
    assert.ok(calls.every(call => call.args.includes('--destination') && call.args.includes('上海')));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('all airports can mix round-trip airports and a specified airport filters both legs', { timeout: 10000 }, async () => {
  const calls = [];
  const flight = (from, to, date) => ({
    ticketPrice: '400',
    journeys: [{
      journeyType: '直达',
      totalDuration: '110',
      segments: [{
        depStationCode: from, depStationShortName: from === 'SHA' ? '虹桥' : from === 'PVG' ? '浦东' : '高崎',
        arrStationCode: to, arrStationShortName: to === 'SHA' ? '虹桥' : to === 'PVG' ? '浦东' : '高崎',
        arrCityCode: to === 'XMN' ? 'XMN' : 'SHA', arrCityName: to === 'XMN' ? '厦门' : '上海',
        depDateTime: `${date} 09:00:00`, arrDateTime: `${date} 10:50:00`,
        duration: '110', marketingTransportName: '测试航司'
      }]
    }]
  });
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => {
      const origin = args[args.indexOf('--origin') + 1];
      const destination = args[args.indexOf('--destination') + 1];
      const date = args[args.indexOf('--dep-date') + 1];
      calls.push({ origin, destination });
      // Simulate an upstream response that includes both airports even for an airport query.
      const itemList = ['SHA', 'PVG'].map(airport =>
        origin === 'XMN' ? flight('XMN', airport, date) : flight(airport, 'XMN', date)
      );
      return { data: { itemList } };
    }
  });
  async function search(originAirport) {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ origin: '上海', originAirport, destination: '厦门', trip: 'round', depDate: '2026-12-12', backDate: '2026-12-16' })
    });
    assert.equal(response.status, 200);
    return (await response.json()).results;
  }
  try {
    const all = await search('');
    assert.equal(all.length, 4);
    assert.equal(new Set(all.map(item => item.id)).size, 4);
    assert.ok(all.some(item => item.outDepartureAirport.code === 'SHA' && item.backArrivalAirport.code === 'PVG'));

    for (const [airport, airportQuery] of [['SHA', '上海虹桥'], ['PVG', 'PVG']]) {
      const exact = await search(airport);
      assert.equal(exact.length, 1);
      assert.equal(exact[0].outDepartureAirport.code, airport);
      assert.equal(exact[0].backArrivalAirport.code, airport);
      assert.ok(calls.some(call => call.origin === airportQuery && call.destination === '厦门'));
      assert.ok(calls.some(call => call.origin === 'XMN' && call.destination === airportQuery));
    }
    assert.deepEqual(await search(''), all);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('nationwide exploration supplements domestic destinations and ranks them first', { timeout: 20000 }, async () => {
  const calls = [];
  const flightResult = (city, code, price) => ({
    data: {
      itemList: [{
        adultPrice: `¥${price}`,
        journeys: [{
          journeyType: '直达',
          totalDuration: '120分钟',
          segments: [{
            depCityCode: 'CAN', depCityName: '广州', depStationCode: 'CAN', depDateTime: '2026-10-08 09:00:00',
            arrCityCode: code, arrCityName: city, arrStationCode: code, arrDateTime: '2026-10-08 11:00:00',
            duration: '120分钟', marketingTransportName: '测试航司'
          }]
        }]
      }]
    }
  });
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async request => {
      calls.push(request);
      const destinationIndex = request.args.indexOf('--destination');
      if (destinationIndex < 0) return request.args.includes('3') ? flightResult('中国台北', 'TPE', 120) : flightResult('首尔', 'SEL', 100);
      const city = request.args[destinationIndex + 1];
      return flightResult(city, `D${String(calls.length).padStart(2, '0')}`, 500 + calls.length);
    }
  });

  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ origin: '广州', destination: 'all', trip: 'oneway', depDate: '2026-10-08', outTimeStart: '06:00', outTimeEnd: '23:00' })
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(calls.filter(call => call.args.includes('--destination')).length, 9);
    assert.equal(result.results.filter(item => item.domestic).length, 10);
    assert.equal(result.results.at(-1).city, '首尔');
    assert.equal(result.results.at(-1).domestic, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('nationwide round trips add fallback destinations when few trips match', { timeout: 20000 }, async () => {
  const calls = [];
  const codesByCity = new Map([['上海', 'SHA'], ['北京', 'BJS']]);
  let outboundDestinationCalls = 0;
  const flightItem = (fromCity, fromCode, toCity, toCode, price, date) => ({
    adultPrice: `¥${price}`,
    journeys: [{
      journeyType: '直达',
      totalDuration: '120分钟',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120分钟', marketingTransportName: '测试航司'
      }]
    }]
  });
  const flightResponse = items => ({ data: { itemList: items } });
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async request => {
      calls.push(request);
      const args = request.args;
      const destinationIndex = args.indexOf('--destination');
      const origin = args[args.indexOf('--origin') + 1];
      const destination = destinationIndex >= 0 ? args[destinationIndex + 1] : '';
      const date = args[args.indexOf('--dep-date') + 1];
      if (destinationIndex < 0) {
        return flightResponse([
          flightItem('广州', 'CAN', '上海', 'SHA', 500, date),
          flightItem('广州', 'CAN', '北京', 'BJS', 550, date)
        ]);
      }
      if (origin === '广州' && destination !== '广州') {
        outboundDestinationCalls++;
        if (outboundDestinationCalls <= 8) throw new Error('暂时没有航班');
        const code = `D${String(outboundDestinationCalls).padStart(2, '0')}`;
        codesByCity.set(destination, code);
        return flightResponse([flightItem('广州', 'CAN', destination, code, 600 + outboundDestinationCalls, date)]);
      }
      const code = args[args.indexOf('--origin') + 1];
      const city = [...codesByCity.entries()].find(([, value]) => value === code)?.[0] || '测试目的地';
      return flightResponse([flightItem(city, code, '广州', 'CAN', 600, date)]);
    }
  });

  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        origin: '广州',
        destination: 'all',
        trip: 'round',
        depDate: '2026-10-08',
        backDate: '2026-10-12'
      })
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(new Set(result.results.map(item => item.code)).size, 6);
    assert.ok(result.results.every(item => item.back));
    assert.equal(outboundDestinationCalls, 12);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

function internationalLeg(from, to, departure, arrival) {
  return {
    journeyType: '直达',
    totalDuration: '180',
    segments: [{
      depCityCode: from[0], depCityName: from[1], depStationCode: from[2], depStationShortName: from[3],
      arrCityCode: to[0], arrCityName: to[1], arrStationCode: to[2], arrStationShortName: to[3],
      depDateTime: departure, arrDateTime: arrival, duration: '180', marketingTransportNo: 'TEST123'
    }]
  };
}

test('domestic preferences filter both legs and keep searches with different preferences separate', { timeout: 8000 }, async () => {
  const guangzhou = ['CAN', '广州', 'CAN', '白云'];
  const hangzhou = ['HGH', '杭州', 'HGH', '萧山'];
  const makeQuote = (from, to, departure, arrival, minutes) => {
    const journey = internationalLeg(from, to, departure, arrival);
    journey.totalDuration = journey.segments[0].duration = String(minutes);
    return { ticketPrice: '450', journeys: [journey] };
  };
  const outbound = [
    makeQuote(guangzhou, hangzhou, '2026-12-20 09:00:00', '2026-12-20 10:50:00', 110),
    makeQuote(guangzhou, hangzhou, '2026-12-20 09:30:00', '2026-12-20 12:00:00', 150),
    makeQuote(guangzhou, hangzhou, '2026-12-20 04:00:00', '2026-12-20 05:55:00', 115)
  ];
  const inbound = [
    makeQuote(hangzhou, guangzhou, '2026-12-23 15:00:00', '2026-12-23 17:00:00', 120),
    makeQuote(hangzhou, guangzhou, '2026-12-23 16:00:00', '2026-12-23 18:10:00', 130),
    makeQuote(hangzhou, guangzhou, '2026-12-23 23:00:00', '2026-12-24 00:50:00', 110)
  ];
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => ({
      data: { itemList: args[args.indexOf('--origin') + 1] === 'HGH' ? inbound : outbound }
    })
  });
  async function search(preferences) {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', originAirport: 'CAN', destination: '杭州',
        trip: 'round', depDate: '2026-12-20', backDate: '2026-12-23', ...preferences
      })
    });
    assert.equal(response.status, 200);
    return (await response.json()).results;
  }
  try {
    assert.equal((await search({})).length, 9);
    assert.equal((await search({ maxFlightHours: 2 })).length, 4);
    assert.equal((await search({ avoidRedeye: true })).length, 4);
    const results = await search({ maxFlightHours: 2, avoidRedeye: true });
    assert.deepEqual(results.map(({ out, back }) => [out, back]), [['09:00', '15:00']]);
    assert.equal((await search({})).length, 9);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('international round-trip quotes keep both legs, the quote and the original taxes', { timeout: 6000 }, async () => {
  const pvg = ['SHA', '上海', 'PVG', '浦东'];
  const sha = ['SHA', '上海', 'SHA', '虹桥'];
  const nrt = ['TYO', '东京', 'NRT', '成田'];
  const hnd = ['TYO', '东京', 'HND', '羽田'];
  const out = internationalLeg(pvg, nrt, '2026-12-12 22:30:00', '2026-12-13 02:30:00');
  const back = internationalLeg(hnd, pvg, '2026-12-16 11:00:00', '2026-12-16 13:00:00');
  const alternative = internationalLeg(nrt, pvg, '2026-12-16 15:00:00', '2026-12-16 17:00:00');
  const wrongAirport = internationalLeg(nrt, sha, '2026-12-16 15:00:00', '2026-12-16 17:00:00');
  const calls = [];
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => {
      calls.push(args);
      return { status: 0, data: { itemList: [
        { ticketPrice: '2402.35', journeys: [out, back], jumpUrl: 'https://router.feizhu.com/test' },
        { ticketPrice: '2800', taxFee: '0', journeys: [out, alternative] },
        { ticketPrice: '200', journeys: [out, wrongAirport] },
        { ticketPrice: '300', currency: 'USD', journeys: [out, back] },
        { ticketPrice: '400', journeys: [out] }
      ] } };
    }
  });

  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ scope: 'international', origin: '上海', originAirport: 'PVG', destination: 'TYO', trip: 'round', depDate: '2026-12-12', backDate: '2026-12-16', passengers: 2 })
    });
    assert.equal(response.status, 200);
    const { results, coverage } = await response.json();
    assert.equal(results.length, 2);
    assert.equal(coverage.completed, 1);
    assert.ok(calls.every(args => args.includes('--back-date') && args.includes('PVG')));
    const [complete, pending] = results;
    assert.equal(complete.feesPending, false);
    assert.equal(complete.feeSource, '接口');
    assert.equal(pending.feesPending, true);
    assert.equal(pending.totalPrice, 4804.7);
    assert.equal(pending.fees, 0);
    assert.equal(pending.outArrivalDate, '2026-12-13');
    assert.equal(pending.outArrivalAirport.code, 'NRT');
    assert.equal(pending.backDepartureAirport.code, 'HND');
    assert.equal(pending.backArrivalAirport.code, 'PVG');
    assert.equal(pending.outSegments[0].arrival, '2026-12-13 02:30:00');
    assert.equal(pending.jumpUrl, 'https://router.feizhu.com/test');

    const exactAirportResponse = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ scope: 'international', origin: '上海', originAirport: 'PVG', destination: 'NRT', trip: 'round', depDate: '2026-12-12', backDate: '2026-12-16' })
    });
    const exactAirport = (await exactAirportResponse.json()).results;
    assert.equal(exactAirport.length, 1);
    assert.equal(exactAirport[0].backDepartureAirport.code, 'NRT');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('international exploration streams progress and recovers fares alongside failed destinations', { timeout: 12000 }, async () => {
  const origin = ['SIN', '新加坡', 'SIN', '樟宜'];
  const tokyo = internationalLeg(origin, ['TYO', '东京', 'NRT', '成田'], '2026-12-15 09:00:00', '2026-12-15 16:00:00');
  const bangkok = internationalLeg(origin, ['BKK', '曼谷', 'BKK', '素万那普'], '2026-12-15 10:00:00', '2026-12-15 12:30:00');
  const calls = [];
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => {
      const destination = args[args.indexOf('--destination') + 1];
      const sort = args[args.indexOf('--sort-type') + 1];
      calls.push(args);
      if (destination === 'LHR' || (destination === 'BKK' && sort === '3')) return { status: 1, message: '查询失败' };
      const itemList = [];
      if (destination === 'TYO') itemList.push({ ticketPrice: '850', journeys: [tokyo] });
      if (destination === 'BKK') itemList.push({ ticketPrice: '630', journeys: [bangkok] });
      return { status: 0, data: { itemList } };
    }
  });

  try {
    const request = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ scope: 'international', origin: 'SIN', destination: 'all', trip: 'oneway', depDate: '2026-12-15' })
    };
    const response = await fetch(`${url}/api/search`, {
      ...request, headers: { ...request.headers, Accept: 'application/x-ndjson' }
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/x-ndjson\b/);
    const [stream, json] = await Promise.all([response.text(), fetch(`${url}/api/search`, request).then(result => result.json())]);
    const events = stream.trim().split('\n').map(line => JSON.parse(line));
    const { type, results, coverage } = events.at(-1);
    assert.equal(events[0].type, 'progress');
    assert.equal(events[0].coverage.matched, 0);
    assert.ok(events.some(event => event.coverage?.phase === 'search' && event.coverage.matched === 1));
    assert.ok(events.some(event => event.coverage?.phase === 'recovery' && event.coverage.matched === 2));
    assert.equal(type, 'result');
    assert.deepEqual(results.map(({ code, totalPrice }) => [code, totalPrice]), [['BKK', 630], ['TYO', 850]]);
    assert.deepEqual(json, { results, coverage });
    assert.equal(coverage.failed, 1);
    assert.equal(coverage.attempted, coverage.planned);
    assert.equal(coverage.completed, coverage.planned - 1);
    const destinations = Object.fromEntries(coverage.destinations.map(({ code, status }) => [code, status]));
    assert.equal(destinations.TYO, 'quoted');
    assert.equal(destinations.BKK, 'quoted');
    assert.equal(destinations.LHR, 'failed');
    assert.equal(destinations.OSA, 'empty');
    assert.equal(destinations.SIN, undefined);
    assert.equal(calls.filter(args => args[args.indexOf('--sort-type') + 1] === '3').length, coverage.planned);
    assert.ok(calls.every(args => args.includes('--destination') && !args.includes('--back-date')));
    assert.ok(calls.every(args => args[args.indexOf('--destination') + 1] !== 'SIN'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('international route falls back to separately booked tickets when a through quote fails', { timeout: 8000 }, async () => {
  const pvg = ['SHA', '上海', 'PVG', '浦东'];
  const bkk = ['BKK', '曼谷', 'BKK', '素万那普'];
  const out = internationalLeg(pvg, bkk, '2026-12-12 22:30:00', '2026-12-13 02:30:00');
  const back = internationalLeg(bkk, pvg, '2026-12-16 11:00:00', '2026-12-16 16:00:00');
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => {
      if (args.includes('--back-date')) return { status: 1, message: '整组往返未返回' };
      const inbound = args[args.indexOf('--origin') + 1] === 'BKK';
      return { status: 0, data: { itemList: [inbound
        ? { ticketPrice: '550', journeys: [back], jumpUrl: 'https://router.feizhu.com/back' }
        : { ticketPrice: '450', taxFee: '75', journeys: [out], jumpUrl: 'https://router.feizhu.com/out' }] } };
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ scope: 'international', origin: '上海', destination: 'BKK', trip: 'round', depDate: '2026-12-12', backDate: '2026-12-16' })
    });
    assert.equal(response.status, 200);
    const { results, coverage } = await response.json();
    assert.equal(results.length, 1);
    const result = results[0];
    assert.equal(result.separateTickets, true);
    assert.equal(result.feesPending, true);
    assert.equal(result.fees, 75);
    assert.equal(result.totalPrice, 1075);
    assert.equal(result.jumpUrl, 'https://router.feizhu.com/out');
    assert.equal(result.backJumpUrl, 'https://router.feizhu.com/back');
    assert.equal(coverage.completed, 1);
    assert.equal(coverage.failed, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('international exploration reports unqueried destinations when the provider restricts access', async () => {
  let calls = 0;
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async () => {
      calls++;
      throw new Error('MCP HTTP 403: Abnormal access behavior detected by risk control');
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url, Accept: 'application/x-ndjson' },
      body: JSON.stringify({ scope: 'international', origin: 'CAN', destination: 'all', trip: 'oneway', depDate: '2026-12-12' })
    });
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    const final = events.at(-1);
    assert.equal(final.type, 'error');
    assert.equal(calls, 1);
    assert.equal(final.coverage.failed, 1);
    assert.equal(final.coverage.destinations.filter(city => city.status === 'unqueried').length, final.coverage.planned - 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('round-trip exploration checks separate tickets beyond the first four destinations', { timeout: 18000 }, async () => {
  const origin = ['CAN', '广州', 'CAN', '白云'];
  const sydney = ['SYD', '悉尼', 'SYD', '悉尼机场'];
  const out = internationalLeg(origin, sydney, '2026-12-12 08:00:00', '2026-12-12 20:00:00');
  const back = internationalLeg(sydney, origin, '2026-12-16 10:00:00', '2026-12-16 19:00:00');
  const { server, url } = await startServer({
    port: 0,
    flyaiRunner: async ({ args }) => {
      if (args.includes('--back-date')) return { status: 1, message: '整组往返未返回' };
      const from = args[args.indexOf('--origin') + 1];
      const to = args[args.indexOf('--destination') + 1];
      const journey = to === 'SYD' ? out : from === 'SYD' ? back : null;
      return { status: 0, data: { itemList: journey ? [{ ticketPrice: '950', taxFee: '75', journeys: [journey] }] : [] } };
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ scope: 'international', origin: '广州', originAirport: 'CAN', destination: 'all', trip: 'round', depDate: '2026-12-12', backDate: '2026-12-16' })
    });
    assert.equal(response.status, 200);
    const { results, coverage } = await response.json();
    assert.equal(results.length, 1);
    assert.equal(results[0].code, 'SYD');
    assert.equal(results[0].separateTickets, true);
    assert.equal(results[0].totalPrice, 2050);
    assert.equal(coverage.completed, coverage.planned);
    assert.equal(coverage.failed, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('domestic fallback applies the short-haul rate at exactly 800 km', () => {
  assert.deepEqual(estimatedSegmentFeeForDistance(800), { distanceKm: 800, amount: 130 });
  assert.deepEqual(estimatedSegmentFeeForDistance(800.1), { distanceKm: 800, amount: 190 });
  assert.deepEqual(estimatedSegmentFeeForDistance(801), { distanceKm: 801, amount: 190 });
});

test('domestic ranking uses estimated round-trip fees and preserves an explicit zero', { timeout: 25000 }, async () => {
  const cities = { CAN: '广州', XMN: '厦门', BJS: '北京', HGH: '杭州' };
  const fares = { XMN: 350, BJS: 310, HGH: 550 };
  const flight = (from, to, fare, date, taxFee) => ({
    ticketPrice: fare,
    ...(taxFee === undefined ? {} : { taxFee }),
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: from, depCityName: cities[from], depStationCode: from, depDateTime: `${date} 09:00:00`,
        arrCityCode: to, arrCityName: cities[to], arrStationCode: to, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司'
      }]
    }]
  });
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const origin = argument('--origin');
      const destination = argument('--destination');
      const date = argument('--dep-date');
      let itemList = [];
      if (!destination) {
        itemList = Object.keys(fares).map(code => flight('CAN', code, fares[code], date, code === 'HGH' ? 0 : undefined));
      } else if (Object.hasOwn(fares, origin) && destination === '广州') {
        itemList = [flight(origin, 'CAN', fares[origin], date, origin === 'HGH' ? '0' : undefined)];
      }
      return { data: { itemList } };
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        origin: '广州', destination: 'all', trip: 'round',
        depDate: '2026-12-08', backDate: '2026-12-12', passengers: 2
      })
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    // The old estimate ranked Beijing first (¥1720 vs. Xiamen's ¥1760 for two adults).
    assert.deepEqual(result.results.map(({ city, rank, fare, fees, totalPrice }) => ({ city, rank, fare, fees, totalPrice })), [
      { city: '厦门', rank: 1, fare: 700, fees: 260, totalPrice: 1920 },
      { city: '北京', rank: 2, fare: 620, fees: 380, totalPrice: 2000 },
      { city: '杭州', rank: 3, fare: 1100, fees: 0, totalPrice: 2200 }
    ]);
    assert.equal(result.results[2].feeSource, '接口');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('weekend mode streams progress, pairs upcoming weekends, and summarizes dates', { timeout: 25000 }, async () => {
  const weekends = upcomingWeekends(2, 3);
  const cities = { CAN: '广州', CSX: '长沙', XMN: '厦门' };
  const flight = (from, to, fare, date) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '90',
      segments: [{
        depCityCode: from, depCityName: cities[from], depStationCode: from, depDateTime: `${date} 09:00:00`,
        arrCityCode: to, arrCityName: cities[to], arrStationCode: to, arrDateTime: `${date} 10:30:00`,
        duration: '90', marketingTransportName: '南航'
      }]
    }]
  });
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const origin = argument('--origin');
      const destination = argument('--destination');
      const date = argument('--dep-date');
      if (!destination) {
        const discount = date === weekends[1].depDate ? 200 : 350;
        return { data: { itemList: [flight('CAN', 'CSX', discount, date), flight('CAN', 'XMN', 420, date)] } };
      }
      if (destination === '广州' && cities[origin]) {
        return { data: { itemList: [flight(origin, 'CAN', 300, date)] } };
      }
      return { data: { itemList: [] } };
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url, Accept: 'application/x-ndjson' },
      body: JSON.stringify({
        scope: 'domestic', dateMode: 'weekend', weekendCount: 2, stayDays: 3,
        origin: '广州', destination: 'all', trip: 'round', passengers: 1,
        outTimeStart: '06:00', outTimeEnd: '23:00', backTimeStart: '06:00', backTimeEnd: '23:00'
      })
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/x-ndjson\b/);
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    const finalEvent = events.at(-1);
    assert.equal(finalEvent.type, 'result');
    assert.ok(events.some(event => event.type === 'progress' && event.coverage?.phase === 'weekend'));
    assert.equal(finalEvent.dateSummary.length, 2);
    assert.equal(finalEvent.dateSummary[1].minPrice, 500);
    assert.equal(finalEvent.results[0].date, weekends[1].depDate);
    assert.equal(finalEvent.results[0].deal.level, 'steal');
    assert.equal(finalEvent.results[0].deal.label, '近期低谷');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('flexible mode scans date range, pairs return by stayDays, and marks steal deals', { timeout: 25000 }, async () => {
  const cities = { CAN: '广州', KWE: '贵阳' };
  const flight = (from, to, fare, date) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '110',
      segments: [{
        depCityCode: from, depCityName: cities[from], depStationCode: from, depDateTime: `${date} 10:00:00`,
        arrCityCode: to, arrCityName: cities[to], arrStationCode: to, arrDateTime: `${date} 11:50:00`,
        duration: '110', marketingTransportName: '南航'
      }]
    }]
  });
  const returnDatesSeen = [];
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const start = argument('--dep-date-start');
      const date = argument('--dep-date');
      const origin = argument('--origin');
      const destination = argument('--destination');
      if (start) {
        return {
          data: {
            itemList: [
              flight('CAN', 'KWE', 200, '2026-12-20'),
              flight('CAN', 'KWE', 500, '2026-12-21'),
              flight('CAN', 'KWE', 520, '2026-12-22')
            ]
          }
        };
      }
      if (origin === 'KWE' && destination === '广州') {
        returnDatesSeen.push(date);
        return { data: { itemList: [flight('KWE', 'CAN', 300, date)] } };
      }
      return { data: { itemList: [] } };
    }
  });
  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', dateMode: 'flexible', windowStart: '2026-12-19', windowEnd: '2026-12-24', stayDays: 3,
        origin: '广州', destination: 'all', trip: 'round', passengers: 1,
        outTimeStart: '06:00', outTimeEnd: '23:00', backTimeStart: '06:00', backTimeEnd: '23:00'
      })
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.ok(returnDatesSeen.includes('2026-12-23'));
    assert.equal(result.results[0].date, '2026-12-20');
    assert.equal(result.results[0].backDate, '2026-12-23');
    assert.equal(result.results[0].deal.level, 'steal');
    assert.equal(result.dateSummary.length, 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('hotel-estimate parses masked and exact prices and handles empty fallback', async () => {
  assert.deepEqual(parseMaskedHotelPrice('¥2xx'), { min: 200, max: 299, mid: 250 });
  assert.deepEqual(parseMaskedHotelPrice('¥7x'), { min: 70, max: 79, mid: 75 });
  assert.deepEqual(parseMaskedHotelPrice('¥340'), { min: 340, max: 340, mid: 340 });

  let calls = 0;
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async request => {
      calls++;
      assert.equal(request.command, 'search-hotel');
      if (request.args.includes('空城市')) return { data: { itemList: [] } };
      return {
        data: {
          itemList: [
            { name: '酒店A', price: '¥2xx', star: '舒适型', interestsPoi: '近地铁', detailUrl: 'https://router.feizhu.com/ws/a' },
            { name: '酒店B', price: '¥3xx', star: '高档型', interestsPoi: '市中心', detailUrl: 'https://router.feizhu.com/ws/b' },
            { name: '酒店C', price: '¥1xx', star: '舒适型', interestsPoi: '火车站', detailUrl: 'https://evil.example.com/x' }
          ]
        }
      };
    }
  });
  try {
    const okRes = await fetch(`${url}/api/hotel-estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ city: '长沙', checkIn: '2026-12-18', checkOut: '2026-12-20' })
    });
    const ok = await okRes.json();
    assert.equal(okRes.status, 200);
    assert.equal(ok.nights, 2);
    assert.equal(ok.nightlyEstimate, 250);
    assert.deepEqual(ok.nightlyRange, [100, 399]);
    assert.equal(ok.totalHotelEstimate, 500);
    assert.equal(ok.samples.length, 3);
    assert.equal(ok.samples[2].detailUrl, '');

    const emptyRes = await fetch(`${url}/api/hotel-estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ city: '空城市', checkIn: '2026-12-18', checkOut: '2026-12-20' })
    });
    const empty = await emptyRes.json();
    assert.equal(emptyRes.status, 200);
    assert.equal(empty.nightlyEstimate, null);
    assert.ok(calls >= 3);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('ai-advice forwards focus and weather context to the AI provider', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-ai-focus-'));
  let capturedPrompt = '';
  let capturedMessages = [];
  let capturedBody = null;
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      capturedBody = parsed;
      capturedMessages = parsed.messages || [];
      capturedPrompt = capturedMessages.map(entry => entry.content || '').join('\n');
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '结合晴天偏好，推荐去厦门。',
              advice: [{ label: '优先考虑', id: 'c1', reason: '晴朗且价格低' }]
            })
          }
        }]
      }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: providerUrl, AI_API_KEY: 'test-key', MODEL_NAME: 'test-model'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const res = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        focus: '想看晴天温暖目的地',
        weather: { XMN: { min: 18, max: 24, code: 0 } },
        results: [{ id: 'c1', city: '厦门', code: 'XMN', date: '2026-12-18', totalPrice: 800, direct: true, deal: { label: '近期低谷' } }]
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(capturedMessages[0]?.role, 'system');
    assert.equal(capturedMessages[1]?.role, 'user');
    assert.match(capturedMessages[0]?.content || '', /常识/);
    assert.equal(capturedBody.response_format?.type, 'json_schema');
    assert.deepEqual(capturedBody.response_format?.json_schema?.schema?.properties?.advice?.items?.properties?.id?.enum, ['c1']);
    assert.ok(capturedBody.response_format?.json_schema?.schema?.properties?.advice?.items?.required?.includes('tradeoff'));
    assert.match(capturedPrompt, /想看晴天温暖目的地/);
    assert.match(capturedPrompt, /18–24°C/);
    assert.match(capturedPrompt, /"sky":"晴"/);
    assert.match(capturedPrompt, /近期低谷/);
    assert.equal(data.advice[0].id, 'c1');
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('ai-advice omits temperature, falls back to responses API, and surfaces HTTP 400 details', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-ai-compat-'));
  let mode = 'responses-fallback';
  const requests = [];
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      requests.push({ url: request.url, hasTemp: Object.hasOwn(parsed, 'temperature') });
      response.setHeader('Content-Type', 'application/json');
      if (Object.hasOwn(parsed, 'temperature')) {
        response.statusCode = 400;
        return response.end(JSON.stringify({ error: { message: 'Unsupported parameter: temperature' } }));
      }
      if (mode === 'responses-fallback' && request.url === '/api/v4/chat/completions') {
        response.statusCode = 400;
        return response.end(JSON.stringify({ error: { message: 'This model only works on v1/responses endpoint' } }));
      }
      if (mode === 'responses-fallback' && request.url === '/api/v4/responses') {
        return response.end(JSON.stringify({
          output_text: JSON.stringify({
            summary: '已自动兼容 Responses 接口。',
            advice: [{ label: '优先考虑', id: 'c1', reason: '价格低且直飞' }]
          })
        }));
      }
      response.statusCode = 400;
      return response.end(JSON.stringify({ error: { message: 'Invalid model id' } }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: `${providerUrl}/api/v4/chat/completions`, AI_API_KEY: 'test-key', MODEL_NAME: 'gpt-5-mini'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const okRes = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ results: [{ id: 'c1', city: '长沙', code: 'CSX', date: '2026-12-18', totalPrice: 780, direct: true }] })
    });
    const okData = await okRes.json();
    assert.equal(okRes.status, 200);
    assert.equal(okData.summary, '已自动兼容 Responses 接口。');
    assert.deepEqual(requests, [
      { url: '/api/v4/chat/completions', hasTemp: false },
      { url: '/api/v4/responses', hasTemp: false }
    ]);

    mode = 'error-detail';
    const errRes = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ results: [{ id: 'c1', city: '长沙', code: 'CSX', date: '2026-12-18', totalPrice: 780, direct: true }] })
    });
    const errData = await errRes.json();
    assert.equal(errRes.status, 502);
    assert.match(errData.error, /HTTP 400：Invalid model id/);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('ai-advice sends FlyWhere User-Agent and x-opencode-session for OpenCode Go or proxies requesting it', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { version } = require('../package.json');

  assert.equal(isOpenCodeUrl('https://opencode.ai/zen/go/v1/chat/completions'), true);
  assert.equal(isOpenCodeUrl('https://opencode.ai/inference/go/v1/chat/completions'), true);
  assert.equal(isOpenCodeUrl('https://proxy.example.com/zen/go/v1/chat/completions'), true);
  assert.equal(isOpenCodeUrl('https://api.openai.com/v1/chat/completions'), false);

  const directory = await mkdtemp(join(tmpdir(), 'flywhere-opencode-session-'));
  const requests = [];
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const sessionHeader = request.headers['x-opencode-session'];
      const userAgent = request.headers['user-agent'];
      requests.push({ url: request.url, userAgent, sessionHeader });
      response.setHeader('Content-Type', 'application/json');
      if (!sessionHeader) {
        response.statusCode = 400;
        return response.end(JSON.stringify({
          error: { message: 'Request is missing x-opencode-session and cannot be routed efficiently.' }
        }));
      }
      return response.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '已携带会话标识返回建议。',
              advice: [{ label: '优先考虑', id: 'c1', reason: '价格低且直飞' }]
            })
          }
        }]
      }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: `${providerUrl}/v1`, AI_API_KEY: 'test-key', MODEL_NAME: 'kimi-k2.5'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);

    const proxyRes = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ results: [{ id: 'c1', city: '长沙', code: 'CSX', date: '2026-12-18', totalPrice: 780, direct: true }] })
    });
    const proxyData = await proxyRes.json();
    assert.equal(proxyRes.status, 200);
    assert.equal(proxyData.summary, '已携带会话标识返回建议。');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].url, '/v1/chat/completions');
    assert.equal(requests[0].userAgent, `FlyWhere/${version}`);
    assert.equal(requests[0].sessionHeader, undefined);
    assert.equal(requests[1].url, '/v1/chat/completions');
    assert.equal(requests[1].userAgent, `FlyWhere/${version}`);
    assert.match(String(requests[1].sessionHeader), /^ses_[a-f0-9]{24}$/);

    const saveRes = await fetch(`${url}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ aiBaseUrl: `${providerUrl}/zen/go/v1`, aiApiKey: 'test-key', model: 'kimi-k2.5' })
    });
    assert.equal(saveRes.status, 200);

    const directRes = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ results: [{ id: 'c1', city: '长沙', code: 'CSX', date: '2026-12-18', totalPrice: 780, direct: true }] })
    });
    assert.equal(directRes.status, 200);
    assert.equal(requests.length, 3);
    assert.equal(requests[2].url, '/zen/go/v1/chat/completions');
    assert.equal(requests[2].userAgent, `FlyWhere/${version}`);
    assert.match(String(requests[2].sessionHeader), /^ses_[a-f0-9]{24}$/);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('enrichAiCandidates precomputes weather, weekday, and Pareto fields', () => {
  const candidates = [
    { id: 'A', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', out: '06:30', totalPrice: 600, direct: false, journeyDuration: 8, duration: 3 },
    { id: 'B', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', out: '10:00', totalPrice: 900, direct: true, journeyDuration: 2.5, duration: 2.5 },
    { id: 'C', city: '成都', code: 'CTU', date: '2026-12-18', backDate: '2026-12-20', out: '12:00', totalPrice: 1000, direct: false, journeyDuration: 9, duration: 4 }
  ];
  const enriched = enrichAiCandidates(candidates, { XMN: { min: 18, max: 24, code: 0, rain: 10 } });
  assert.equal(enriched[0].outWeekday, '周五');
  assert.equal(enriched[0].backWeekday, '周日');
  assert.equal(enriched[0].nights, 2);
  assert.equal(enriched[0].weekdaysSpanned, 1);
  assert.equal(enriched[0].earlyOrLate, true);
  assert.deepEqual(enriched[0].weather, { temp: '18–24°C', sky: '晴', rain: 10 });
  assert.equal(enriched[0].paretoOptimal, true);

  assert.equal(enriched[1].priceDeltaVsCheapest, 300);
  assert.equal(enriched[1].durationRank, 1);
  assert.equal(enriched[1].paretoOptimal, true);
  assert.equal(enriched[1].earlyOrLate, undefined);

  assert.equal(enriched[2].paretoOptimal, false);
});

test('ruleBasedAdvice picks cheapest/easiest/balanced and notes feesPending', () => {
  const candidates = [
    { id: 'A', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 600, direct: false, journeyDuration: 8, duration: 3 },
    { id: 'B', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 900, direct: true, journeyDuration: 2.5, duration: 2.5 },
    { id: 'C', city: '成都', code: 'CTU', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1000, direct: false, journeyDuration: 9, duration: 4 }
  ];
  const result = ruleBasedAdvice(candidates);
  assert.deepEqual(result.advice.map(item => item.label), ['优先考虑', '最省钱', '少折腾']);
  assert.equal(result.advice.every(item => item.source === 'rule'), true);
  assert.equal(result.advice[1].id, 'A');
  assert.equal(result.advice[2].id, 'B');
  assert.equal(result.advice.every(item => !item.tradeoff.includes('贵 ¥0') && !item.tradeoff.includes('多约 0 小时')), true);
  assert.match(result.advice[0].tradeoff, /换来最快行程|换来直飞/);
  assert.match(result.advice[2].tradeoff, /换来直飞/);

  const pendingResult = ruleBasedAdvice([{ ...candidates[0], feesPending: true }, candidates[1], candidates[2]]);
  assert.equal(pendingResult.advice[1].id, 'A');
  assert.match(pendingResult.advice[1].reason, /税费待确认/);
});

test('normalizeAiAdvice drops unknown ids, maps non-standard labels, and dedupes', () => {
  const candidates = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const normalized = normalizeAiAdvice({
    summary: '综合建议',
    advice: [
      { id: 'unknown', label: '优先考虑', reason: 'should drop' },
      { id: 'c1', label: '未知标签', reason: '第一条' },
      { id: 'c2', label: '最省钱', reason: '第二条' },
      { id: 'c3', label: '最省钱', reason: '重复标签应忽略' }
    ]
  }, candidates);
  assert.equal(normalized.advice.length, 2);
  assert.deepEqual(normalized.advice, [
    { id: 'c1', label: '优先考虑', reason: '第一条', source: 'ai' },
    { id: 'c2', label: '最省钱', reason: '第二条', source: 'ai' }
  ]);
  const withPrefix = normalizeAiAdvice({
    summary: 's',
    advice: [{ id: 'c1', label: '优先考虑', reason: 'r', tradeoff: '取舍：贵 ¥200' }]
  }, candidates);
  assert.equal(withPrefix.advice[0].tradeoff, '贵 ¥200');
});

test('ai-advice retries once on invalid JSON and succeeds on second response', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-ai-retry-'));
  const prompts = [];
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      prompts.push(parsed.messages?.at(-1)?.content || '');
      response.setHeader('Content-Type', 'application/json');
      if (prompts.length === 1) {
        return response.end(JSON.stringify({ choices: [{ message: { content: 'not json' } }] }));
      }
      return response.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '重试后成功。',
              advice: [{ label: '优先考虑', id: 'c1', reason: '直飞且价格合理' }]
            })
          }
        }]
      }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: providerUrl, AI_API_KEY: 'test-key', MODEL_NAME: 'test-model'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const res = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        results: [
          { id: 'c1', city: '厦门', code: 'XMN', date: '2026-12-18', totalPrice: 800, direct: true, journeyDuration: 2.5 },
          { id: 'c2', city: '成都', code: 'CTU', date: '2026-12-18', totalPrice: 600, direct: false, journeyDuration: 6 }
        ]
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], /上一次输出无效/);
    assert.equal(data.advice.length, 3);
    assert.equal(data.advice[0].source, 'ai');
    assert.equal(data.advice[1].source, 'rule');
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('ai-advice falls back to rules after retry returns invalid ids', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-ai-fallback-'));
  let calls = 0;
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      calls++;
      response.setHeader('Content-Type', 'application/json');
      return response.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({ summary: 'x', advice: [{ label: '优先考虑', id: 'nope', reason: 'r' }] })
          }
        }]
      }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: providerUrl, AI_API_KEY: 'test-key', MODEL_NAME: 'test-model'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const res = await fetch(`${url}/api/ai-advice`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        results: [
          { id: 'c1', city: '厦门', code: 'XMN', date: '2026-12-18', totalPrice: 800, direct: true, journeyDuration: 2.5 },
          { id: 'c2', city: '成都', code: 'CTU', date: '2026-12-18', totalPrice: 600, direct: false, journeyDuration: 6 }
        ]
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
    assert.equal(data.fallback, true);
    assert.equal(data.advice.length, 3);
    assert.equal(data.advice.every(item => item.source === 'rule'), true);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('ai-advice caches response_format incompatibility per endpoint and model', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-ai-schema-cache-'));
  const requests = [];
  const provider = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      requests.push({ hasResponseFormat: Object.hasOwn(parsed, 'response_format') });
      response.setHeader('Content-Type', 'application/json');
      if (Object.hasOwn(parsed, 'response_format')) {
        response.statusCode = 400;
        return response.end(JSON.stringify({ error: { message: 'response_format json_schema is not supported' } }));
      }
      return response.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '已降级为普通 JSON 提示。',
              advice: [{ label: '优先考虑', id: 'c1', reason: '价格低且直飞' }]
            })
          }
        }]
      }));
    });
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}`;
  const child = spawn(process.execPath, ['server.js'], {
    cwd: join(__dirname, '..'),
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: '0',
      FLYWHERE_CONFIG_PATH: join(directory, 'settings.json'),
      AI_BASE_URL: providerUrl, AI_API_KEY: 'test-key', MODEL_NAME: 'test-model'
    }
  });
  try {
    const [stdout] = await once(child.stdout, 'data');
    const url = stdout.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(url);
    const body = JSON.stringify({
      results: [{ id: 'c1', city: '厦门', code: 'XMN', date: '2026-12-18', totalPrice: 800, direct: true, journeyDuration: 2.5 }]
    });
    const first = await fetch(`${url}/api/ai-advice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body });
    assert.equal(first.status, 200);
    assert.deepEqual(requests, [{ hasResponseFormat: true }, { hasResponseFormat: false }]);

    const second = await fetch(`${url}/api/ai-advice`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: url }, body });
    assert.equal(second.status, 200);
    assert.deepEqual(requests, [
      { hasResponseFormat: true },
      { hasResponseFormat: false },
      { hasResponseFormat: false }
    ]);
  } finally {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('selectAiCandidates samples multi-objective candidates and preserves input order', () => {
  const small = [{ id: 's1' }, { id: 's2' }];
  assert.equal(selectAiCandidates(small, 30), small);

  const candidates = [];
  for (let i = 0; i < 39; i++) {
    candidates.push({
      id: `t-${i}`,
      city: `城市${i}`,
      code: `C${i}`,
      totalPrice: 300 + i * 10,
      direct: false,
      journeyDuration: 8
    });
  }
  const dirItem = {
    id: 'dir-last',
    city: '直飞城',
    code: 'DIR',
    totalPrice: 2000,
    direct: true,
    journeyDuration: 2
  };
  candidates.push(dirItem);

  const selected = selectAiCandidates(candidates, 30);
  assert.equal(selected.length, 30);
  assert.equal(selected.some(item => item.id === 'dir-last'), true);
  const indexById = new Map(candidates.map((item, idx) => [item.id, idx]));
  for (let i = 1; i < selected.length; i++) {
    assert.ok(indexById.get(selected[i - 1].id) < indexById.get(selected[i].id));
  }
});

test('selectAiCandidates increases direct candidates when focus prefers direct flights', () => {
  const candidates = [];
  for (let i = 0; i < 28; i++) {
    candidates.push({
      id: `tr-${i}`,
      city: `城市${i}`,
      code: `C${i}`,
      totalPrice: 400 + i * 10,
      direct: false,
      journeyDuration: 3
    });
  }
  for (let i = 0; i < 12; i++) {
    candidates.push({
      id: `dr-${i}`,
      city: `城市${i}`,
      code: `C${i}`,
      totalPrice: 900 + i * 10,
      direct: true,
      journeyDuration: 3.5
    });
  }
  const balancedDirect = selectAiCandidates(candidates, 30, '').filter(item => item.direct).length;
  const focusDirect = selectAiCandidates(candidates, 30, '带家人轻松直飞少折腾').filter(item => item.direct).length;
  assert.ok(focusDirect > balancedDirect, `expected ${focusDirect} > ${balancedDirect}`);
});

test('anchorAdvice enforces rule picks and validates numeric claims in reasons', () => {
  const candidates = [
    { id: 'A', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 600, direct: false, journeyDuration: 8, duration: 3 },
    { id: 'B', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 900, direct: true, journeyDuration: 2.5, duration: 2.5 },
    { id: 'C', city: '成都', code: 'CTU', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1000, direct: false, journeyDuration: 9, duration: 4 }
  ];
  const enriched = enrichAiCandidates(candidates);

  const cheapestOverride = anchorAdvice(
    [{ label: '最省钱', id: 'C', reason: '最省钱', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(cheapestOverride.advice[0].id, 'A');
  assert.equal(cheapestOverride.advice[0].source, 'rule');
  assert.deepEqual(cheapestOverride.corrections, [{ label: '最省钱', kind: 'pick' }]);

  const easiestOverride = anchorAdvice(
    [{ label: '少折腾', id: 'A', reason: '凑合', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(easiestOverride.advice[0].id, 'B');
  assert.equal(easiestOverride.advice[0].source, 'rule');

  const paretoNoFocus = anchorAdvice(
    [{ label: '优先考虑', id: 'C', reason: '成都好玩', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.notEqual(paretoNoFocus.advice[0].id, 'C');
  assert.equal(paretoNoFocus.advice[0].source, 'rule');

  const paretoWithFocus = anchorAdvice(
    [{ label: '优先考虑', id: 'C', reason: '想吃辣选成都', source: 'ai' }],
    candidates, enriched, { focus: '想吃辣' }
  );
  assert.equal(paretoWithFocus.advice[0].id, 'C');
  assert.equal(paretoWithFocus.advice[0].source, 'ai');

  const validReason = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '直飞，比最省钱贵 ¥300', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(validReason.advice[0].reason, '直飞，比最省钱贵 ¥300');
  assert.deepEqual(validReason.corrections, []);

  const wrongPrice = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '只要 ¥500', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(wrongPrice.advice[0].id, 'B');
  assert.equal(wrongPrice.advice[0].source, 'ai');
  assert.match(wrongPrice.advice[0].reason, /直飞/);
  assert.deepEqual(wrongPrice.corrections, [{ label: '少折腾', kind: 'reason' }]);

  const validHours = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '总行程 2.5 小时', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(validHours.advice[0].reason, '总行程 2.5 小时');
  assert.deepEqual(validHours.corrections, []);

  const wrongHours = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '总行程 4 小时', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(wrongHours.advice[0].id, 'B');
  assert.equal(wrongHours.advice[0].source, 'ai');
  assert.match(wrongHours.advice[0].reason, /直飞/);
  assert.deepEqual(wrongHours.corrections, [{ label: '少折腾', kind: 'reason' }]);

  const commaValid = anchorAdvice(
    [{ label: '优先考虑', id: 'C', reason: '总价 ¥1,000，比最省钱贵 400 元', source: 'ai' }],
    candidates, enriched, { focus: '想吃辣' }
  );
  assert.equal(commaValid.advice[0].reason, '总价 ¥1,000，比最省钱贵 400 元');
  assert.deepEqual(commaValid.corrections, []);

  const commaInvalid = anchorAdvice(
    [{ label: '优先考虑', id: 'C', reason: '总价 ¥1,500', source: 'ai' }],
    candidates, enriched, { focus: '想吃辣' }
  );
  assert.equal(commaInvalid.advice[0].id, 'C');
  assert.deepEqual(commaInvalid.corrections, [{ label: '优先考虑', kind: 'reason' }]);

  const noDurationCandidates = [
    { id: 'D1', city: '厦门', code: 'XMN', totalPrice: 600, direct: false },
    { id: 'D2', city: '成都', code: 'CTU', totalPrice: 800, direct: true }
  ];
  const noDurationEnriched = enrichAiCandidates(noDurationCandidates);
  const noDurationBalanced = anchorAdvice(
    [{ label: '优先考虑', id: 'D2', reason: '直飞省心', source: 'ai' }],
    noDurationCandidates, noDurationEnriched, { focus: '' }
  );
  assert.equal(noDurationBalanced.advice[0].id, 'D2');
  assert.equal(noDurationBalanced.advice[0].source, 'ai');
  assert.deepEqual(noDurationBalanced.corrections, []);
});

test('selectAiCandidates increases low-weekday weekend flights when focus prefers less leave', () => {
  const candidates = [];
  for (let i = 0; i < 28; i++) {
    candidates.push({
      id: `wd-${i}`,
      city: `城市${i}`,
      code: `C${i}`,
      date: '2026-12-14',
      backDate: '2026-12-18',
      totalPrice: 400 + i * 10,
      direct: false,
      journeyDuration: 3
    });
  }
  for (let i = 0; i < 12; i++) {
    candidates.push({
      id: `wk-${i}`,
      city: `城市${i}`,
      code: `C${i}`,
      date: '2026-12-18',
      backDate: '2026-12-20',
      totalPrice: 900 + i * 10,
      direct: false,
      journeyDuration: 3.5
    });
  }
  const countWeekend = list => list.filter(item => item.date === '2026-12-18').length;
  const baselineWeekend = countWeekend(selectAiCandidates(candidates, 30, ''));
  const focusWeekend = countWeekend(selectAiCandidates(candidates, 30, '尽量少请假，优先周末或短行程'));
  assert.ok(focusWeekend > baselineWeekend, `expected ${focusWeekend} > ${baselineWeekend}`);
});

test('domestic round-trip rejects chronological conflicts while preserving next-day returns', { timeout: 15000 }, async () => {
  assert.equal(isChronologicallyValidRoundTrip({ date: '2026-10-08', arrivalDate: '2026-10-08', arrivalTime: '14:30' }, { date: '2026-10-08', time: '13:00' }), false);
  assert.equal(isChronologicallyValidRoundTrip({ date: '2026-10-08', arrivalDate: '2026-10-09', arrivalTime: '01:30' }, { date: '2026-10-09', time: '01:00' }), false);
  assert.equal(isChronologicallyValidRoundTrip({ date: '2026-10-08', arrivalDate: '2026-10-08', arrivalTime: '14:30' }, { date: '2026-10-09', time: '13:00' }), true);

  const makeSeg = (fromCode, fromCity, toCode, toCity, depDt, arrDt, flightNo) => ({
    depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode,
    arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode,
    depDateTime: depDt, arrDateTime: arrDt, duration: '120',
    marketingTransportName: '测试航司', marketingTransportNo: flightNo
  });
  const makeItem = (fare, seg) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{ journeyType: '直达', totalDuration: '120', segments: [seg] }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const origin = args[args.indexOf('--origin') + 1];
      const date = args[args.indexOf('--dep-date') + 1];
      if (origin === '广州' && date === '2026-11-10') {
        return {
          data: {
            itemList: [
              makeItem(300, makeSeg('CAN', '广州', 'XMN', '厦门', '2026-11-10 12:30:00', '2026-11-10 14:30:00', 'CA101')),
              makeItem(400, makeSeg('CAN', '广州', 'XMN', '厦门', '2026-11-10 23:00:00', '2026-11-11 01:30:00', 'CA102'))
            ]
          }
        };
      }
      if (origin === 'XMN' && date === '2026-11-10') {
        return {
          data: {
            itemList: [
              makeItem(200, makeSeg('XMN', '厦门', 'CAN', '广州', '2026-11-10 13:00:00', '2026-11-10 15:00:00', 'CA201')),
              makeItem(450, makeSeg('XMN', '厦门', 'CAN', '广州', '2026-11-10 17:00:00', '2026-11-10 19:00:00', 'CA202'))
            ]
          }
        };
      }
      if (origin === 'XMN' && date === '2026-11-11') {
        return {
          data: {
            itemList: [
              makeItem(200, makeSeg('XMN', '厦门', 'CAN', '广州', '2026-11-11 01:00:00', '2026-11-11 03:00:00', 'CA203')),
              makeItem(350, makeSeg('XMN', '厦门', 'CAN', '广州', '2026-11-11 13:00:00', '2026-11-11 15:00:00', 'CA204'))
            ]
          }
        };
      }
      return { data: { itemList: [] } };
    }
  });

  try {
    const sameDayRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '厦门', trip: 'round',
        depDate: '2026-11-10', backDate: '2026-11-10',
        outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
      })
    });
    const sameDayData = await sameDayRes.json();
    assert.equal(sameDayRes.status, 200);
    assert.equal(sameDayData.results.length, 1);
    assert.equal(sameDayData.results[0].out, '12:30');
    assert.equal(sameDayData.results[0].back, '17:00');

    const nextDayRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '厦门', trip: 'round',
        depDate: '2026-11-10', backDate: '2026-11-11',
        outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
      })
    });
    const nextDayData = await nextDayRes.json();
    assert.equal(nextDayRes.status, 200);
    assert.ok(nextDayData.results.some(item => item.out === '12:30' && item.back === '13:00'));
    assert.ok(!nextDayData.results.some(item => item.out === '23:00' && item.back === '01:00'));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('sliceDateRange provides contiguous coverage up to 45 days and respects maxDays in bounded sampling', () => {
  const daysSpan = slice => {
    const start = Date.parse(`${slice.start}T00:00:00Z`);
    const end = Date.parse(`${slice.end}T00:00:00Z`);
    return Math.round((end - start) / 86400000) + 1;
  };
  for (const [start, end, expectedLen] of [
    ['2026-12-01', '2026-12-14', 2],
    ['2026-12-01', '2026-12-30', 5],
    ['2026-12-01', '2027-01-14', 7]
  ]) {
    const slices = sliceDateRange(start, end, 7, 7);
    assert.equal(slices.length, expectedLen);
    assert.equal(slices[0].start, start);
    assert.equal(slices.at(-1).end, end);
    for (let i = 0; i < slices.length; i++) {
      assert.ok(daysSpan(slices[i]) <= 7);
      if (i > 0) {
        const prevEnd = Date.parse(`${slices[i - 1].end}T00:00:00Z`);
        const curStart = Date.parse(`${slices[i].start}T00:00:00Z`);
        assert.equal(curStart - prevEnd, 86400000);
      }
    }
  }
  const sampled = sliceDateRange('2026-12-01', '2027-01-14', 7, 4);
  assert.equal(sampled.length, 4);
  assert.equal(sampled[0].start, '2026-12-01');
  assert.equal(sampled.at(-1).end, '2027-01-14');
  for (const slice of sampled) {
    assert.equal(daysSpan(slice), 7);
  }
});

test('domestic sorting ranks Tianjin and unlisted Chinese cities purely by price above foreign destinations', { timeout: 20000 }, async () => {
  assert.equal(isDomesticDestination({ city: '天津', code: 'TSN' }), true);
  assert.equal(isDomesticDestination({ city: '延吉', code: 'YNJ', segments: [{ arrCityAbroad: false, arrCityCode: 'YNJ' }] }), true);
  assert.equal(isDomesticDestination({ city: '首尔', code: 'SEL', segments: [{ arrCityAbroad: true, arrCityCode: 'SEL' }] }), false);

  const makeFlight = (city, code, fare, abroad) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: 'CAN', depCityName: '广州', depStationCode: 'CAN', depDateTime: '2026-11-15 09:00:00',
        arrCityCode: code, arrCityName: city, arrStationCode: code, arrDateTime: '2026-11-15 11:00:00',
        arrCityAbroad: abroad, duration: '120', marketingTransportName: '测试航司'
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const destIndex = args.indexOf('--destination');
      if (destIndex < 0) {
        return {
          data: {
            itemList: [
              makeFlight('首尔', 'SEL', 100, true),
              makeFlight('厦门', 'XMN', 580, false),
              makeFlight('天津', 'TSN', 280, false),
              makeFlight('延吉', 'YNJ', 260, false)
            ]
          }
        };
      }
      return { data: { itemList: [] } };
    }
  });

  try {
    const response = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: 'all', trip: 'oneway',
        depDate: '2026-11-15', outTimeStart: '00:00', outTimeEnd: '23:59'
      })
    });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(result.results.map(item => item.city), ['延吉', '天津', '厦门']);
    assert.ok(result.results.every(item => item.domestic === true));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('failed return leg search is not cached as empty when FlyAI recovers', { timeout: 15000 }, async () => {
  let failReturn = true;
  const makeItem = (fromCode, fromCity, toCode, toCity, date, fare) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司'
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const origin = args[args.indexOf('--origin') + 1];
      const date = args[args.indexOf('--dep-date') + 1];
      if (origin === '广州') {
        return { data: { itemList: [makeItem('CAN', '广州', 'HGH', '杭州', date, 400)] } };
      }
      if (failReturn) throw new Error('FlyAI 查询超时');
      return { data: { itemList: [makeItem('HGH', '杭州', 'CAN', '广州', date, 450)] } };
    }
  });

  try {
    const payload = {
      scope: 'domestic', origin: '广州', destination: '杭州', trip: 'round',
      depDate: '2026-11-20', backDate: '2026-11-23',
      outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
    };
    const first = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    assert.equal(first.status, 502);

    failReturn = false;
    const second = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    const secondData = await second.json();
    assert.equal(second.status, 200);
    assert.equal(secondData.results.length, 1);
    assert.equal(secondData.results[0].totalPrice, 850);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('search returns results above maxBudget so client budget increase works without re-querying', { timeout: 15000 }, async () => {
  const makeItem = (fromCode, fromCity, toCode, toCity, date, fare) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司'
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const origin = argument('--origin');
      const dest = argument('--destination');
      const date = argument('--dep-date') || argument('--dep-date-start');
      if (origin === '广州') {
        const items = [
          makeItem('CAN', '广州', 'CTU', '成都', date, 350),
          makeItem('CAN', '广州', 'XIY', '西安', date, 600)
        ].filter(entry => !dest || entry.journeys[0].segments[0].arrCityName === dest);
        return { data: { itemList: items } };
      }
      if (origin === 'CTU') return { data: { itemList: [makeItem('CTU', '成都', 'CAN', '广州', date, 350)] } };
      if (origin === 'XIY') return { data: { itemList: [makeItem('XIY', '西安', 'CAN', '广州', date, 500)] } };
      return { data: { itemList: [] } };
    }
  });

  try {
    const fixedRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '成都', trip: 'round',
        depDate: '2026-11-25', backDate: '2026-11-28', maxBudget: 500,
        outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
      })
    });
    const fixedData = await fixedRes.json();
    assert.equal(fixedRes.status, 200);
    assert.equal(fixedData.results.length, 1);
    assert.equal(fixedData.results[0].totalPrice, 700);

    const flexRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', dateMode: 'flexible',
        windowStart: '2026-12-02', windowEnd: '2026-12-06', stayDays: 3,
        origin: '广州', destination: 'all', trip: 'round', maxBudget: 800,
        outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
      })
    });
    const flexData = await flexRes.json();
    assert.equal(flexRes.status, 200);
    assert.ok(flexData.results.some(item => item.code === 'CTU' && item.totalPrice === 700));
    assert.ok(flexData.results.some(item => item.code === 'XIY' && item.totalPrice === 1100));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('resolveWeatherForTrip and enrichAiCandidates match exact trip dates and omit out-of-window weather', () => {
  const weatherEntry = {
    code: 0,
    min: 10,
    max: 28,
    rain: 80,
    startDate: '2026-12-15',
    endDate: '2026-12-29',
    daily: {
      '2026-12-18': { code: 0, min: 18, max: 25, rain: 5 },
      '2026-12-19': { code: 1, min: 19, max: 26, rain: 10 },
      '2026-12-25': { code: 61, min: 11, max: 16, rain: 80 },
      '2026-12-26': { code: 3, min: 10, max: 15, rain: 40 }
    }
  };
  assert.deepEqual(resolveWeatherForTrip(weatherEntry, '2026-12-18', '2026-12-19'), {
    code: 0, min: 18, max: 26, rain: 10, startDate: '2026-12-18', endDate: '2026-12-19'
  });
  assert.deepEqual(resolveWeatherForTrip(weatherEntry, '2026-12-25', '2026-12-26'), {
    code: 61, min: 10, max: 16, rain: 80, startDate: '2026-12-25', endDate: '2026-12-26'
  });
  assert.equal(resolveWeatherForTrip(weatherEntry, '2027-01-08', '2027-01-11'), null);

  const enriched = enrichAiCandidates([
    { id: 'in-win', city: '厦门', code: 'XMN', date: '2026-12-25', backDate: '2026-12-26', totalPrice: 700, direct: true, journeyDuration: 3, duration: 3 },
    { id: 'out-win', city: '厦门', code: 'XMN', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 650, direct: true, journeyDuration: 3, duration: 3 }
  ], { XMN: weatherEntry });
  assert.deepEqual(enriched[0].weather, { temp: '10–16°C', sky: '有雨', rain: 80 });
  assert.equal(enriched[1].weather, undefined);
});

test('inline script in index.html has valid JavaScript syntax', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 1);
  for (const [, code] of scripts) {
    new vm.Script(code, { filename: 'index.html' });
  }
});

test('non-numeric fare strings like 暂无报价 are skipped instead of parsing as ¥0', { timeout: 15000 }, async () => {
  const makeItem = (fare, tax, flightNo) => ({
    ticketPrice: fare,
    taxFee: tax,
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: 'CAN', depCityName: '广州', depStationCode: 'CAN', depDateTime: '2026-12-08 09:00:00',
        arrCityCode: 'XMN', arrCityName: '厦门', arrStationCode: 'XMN', arrDateTime: '2026-12-08 11:00:00',
        duration: '120', marketingTransportName: '测试航司', marketingTransportNo: flightNo
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async () => ({
      data: {
        itemList: [
          makeItem('暂无报价', '0', 'CZ101'),
          makeItem('--', '0', 'CZ102'),
          makeItem('0', '0', 'CZ103'),
          makeItem('¥520', '0', 'CZ104')
        ]
      }
    })
  });

  try {
    const res = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '厦门', trip: 'oneway',
        depDate: '2026-12-08', outTimeStart: '00:00', outTimeEnd: '23:59'
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.results.length, 1);
    assert.equal(data.results[0].totalPrice, 520);
    assert.equal(data.results[0].fees, 0);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('anchorAdvice rejects misquoted candidate price while allowing comparative references', () => {
  const candidates = [
    { id: 'A', city: '天津', code: 'TSN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 600, direct: false, journeyDuration: 6, duration: 3 },
    { id: 'B', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1350, direct: true, journeyDuration: 2, duration: 2 }
  ];
  const enriched = enrichAiCandidates(candidates);

  const misquoted = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '总价 ¥600，直飞省心', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(misquoted.advice[0].id, 'B');
  assert.deepEqual(misquoted.corrections, [{ label: '少折腾', kind: 'reason' }]);
  assert.match(misquoted.advice[0].reason, /直飞/);

  const validComparison = anchorAdvice(
    [{ label: '少折腾', id: 'B', reason: '直飞 2 小时，比最低价 ¥600 贵 ¥750', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.equal(validComparison.advice[0].reason, '直飞 2 小时，比最低价 ¥600 贵 ¥750');
  assert.deepEqual(validComparison.corrections, []);
});

test('domestic round-trip preserves both outbound jumpUrl and inbound backJumpUrl', { timeout: 15000 }, async () => {
  const makeItem = (fromCode, fromCity, toCode, toCity, date, fare, jumpUrl) => ({
    ticketPrice: fare,
    taxFee: '0',
    jumpUrl,
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司'
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const origin = argument('--origin');
      const date = argument('--dep-date');
      if (origin === '广州') {
        return { data: { itemList: [makeItem('CAN', '广州', 'NKG', '南京', date, 400, 'https://www.fliggy.com/out')] } };
      }
      return { data: { itemList: [makeItem('NKG', '南京', 'CAN', '广州', date, 420, 'https://www.fliggy.com/back')] } };
    }
  });

  try {
    const roundRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '南京', trip: 'round',
        depDate: '2026-12-10', backDate: '2026-12-13',
        outTimeStart: '00:00', outTimeEnd: '23:59', backTimeStart: '00:00', backTimeEnd: '23:59'
      })
    });
    const roundData = await roundRes.json();
    assert.equal(roundRes.status, 200);
    assert.equal(roundData.results[0].jumpUrl, 'https://www.fliggy.com/out');
    assert.equal(roundData.results[0].backJumpUrl, 'https://www.fliggy.com/back');

    const onewayRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic', origin: '广州', destination: '南京', trip: 'oneway',
        depDate: '2026-12-10', outTimeStart: '00:00', outTimeEnd: '23:59'
      })
    });
    const onewayData = await onewayRes.json();
    assert.equal(onewayRes.status, 200);
    assert.equal(onewayData.results[0].jumpUrl, 'https://www.fliggy.com/out');
    assert.equal(onewayData.results[0].backJumpUrl, undefined);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('user-state persists history, visited cities, and preferences across server restarts on different random ports', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-user-state-'));
  const userStatePath = join(directory, 'user-state.json');

  const validRecord = {
    id: '1700000000000',
    savedAt: '2026-12-14T10:00:00.000Z',
    query: { scope: 'domestic', originValue: '广州 · 白云', destination: 'all', trip: 'round' },
    results: [{ id: 'r1', city: '厦门', code: 'XMN', totalPrice: 680 }]
  };

  let firstUrl = '';
  const server1 = await startServer({ host: '127.0.0.1', port: 0, userStatePath });
  firstUrl = server1.url;
  try {
    const initialRes = await fetch(`${server1.url}/api/user-state`);
    assert.equal(initialRes.status, 200);
    const initialData = await initialRes.json();
    assert.deepEqual(initialData, {
      exists: false,
      history: [],
      visited: [],
      origin: '',
      passengers: '',
      scope: ''
    });

    const saveRes = await fetch(`${server1.url}/api/user-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: server1.url },
      body: JSON.stringify({
        history: [validRecord, { bad: true }],
        visited: ['XMN', 'CTU', 'XMN', ''],
        origin: '广州 · 白云',
        passengers: '2',
        scope: 'international'
      })
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.exists, true);
    assert.equal(saved.history.length, 1);
    assert.deepEqual(saved.visited, ['XMN', 'CTU']);
    assert.equal(saved.origin, '广州 · 白云');
    assert.equal(saved.passengers, '2');
    assert.equal(saved.scope, 'international');

    const patchRes = await fetch(`${server1.url}/api/user-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: server1.url },
      body: JSON.stringify({
        visited: ['XMN', 'CTU', 'TSN'],
        passengers: '99'
      })
    });
    assert.equal(patchRes.status, 200);
    const patched = await patchRes.json();
    assert.equal(patched.history.length, 1);
    assert.equal(patched.origin, '广州 · 白云');
    assert.equal(patched.scope, 'international');
    assert.deepEqual(patched.visited, ['XMN', 'CTU', 'TSN']);
    assert.equal(patched.passengers, '');
  } finally {
    await new Promise(resolve => server1.server.close(resolve));
  }

  const server2 = await startServer({ host: '127.0.0.1', port: 0, userStatePath });
  try {
    assert.notEqual(server2.url, firstUrl);
    const reloadedRes = await fetch(`${server2.url}/api/user-state`);
    assert.equal(reloadedRes.status, 200);
    const reloaded = await reloadedRes.json();
    assert.equal(reloaded.exists, true);
    assert.equal(reloaded.history.length, 1);
    assert.equal(reloaded.history[0].id, '1700000000000');
    assert.deepEqual(reloaded.visited, ['XMN', 'CTU', 'TSN']);
    assert.equal(reloaded.origin, '广州 · 白云');
    assert.equal(reloaded.scope, 'international');
  } finally {
    await new Promise(resolve => server2.server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('domestic search does not cache incomplete results when upstream returns non-zero business status', { timeout: 15000 }, async () => {
  let upstreamDegraded = true;
  const makeItem = (fromCode, fromCity, toCode, toCity, date, fare, flightNo) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司', marketingTransportNo: flightNo
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const sort = argument('--sort-type');
      const date = argument('--dep-date');
      if (upstreamDegraded && sort === '4') {
        return { status: 1, message: '上游服务繁忙' };
      }
      if (sort === '4') {
        return { status: 0, data: { itemList: [makeItem('CAN', '广州', 'TAO', '青岛', date, 260, 'SC401')] } };
      }
      return { status: 0, data: { itemList: [makeItem('CAN', '广州', 'TAO', '青岛', date, 580, 'SC301')] } };
    }
  });

  try {
    const payload = {
      scope: 'domestic', origin: '广州', destination: '青岛', trip: 'oneway',
      depDate: '2026-12-22', outTimeStart: '00:00', outTimeEnd: '23:59'
    };
    const firstRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    const firstData = await firstRes.json();
    assert.equal(firstRes.status, 200);
    assert.equal(firstData.results.length, 1);
    assert.equal(firstData.results[0].totalPrice, 580);

    upstreamDegraded = false;
    const secondRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    const secondData = await secondRes.json();
    assert.equal(secondRes.status, 200);
    assert.equal(secondData.results.length, 2);
    assert.equal(secondData.results[0].totalPrice, 260);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('flexible search reports partial completion when one sortType fails instead of reporting all completed', { timeout: 15000 }, async () => {
  let failSort8 = true;
  const makeItem = (fromCode, fromCity, toCode, toCity, date, fare, flightNo) => ({
    ticketPrice: fare,
    taxFee: '0',
    journeys: [{
      journeyType: '直达',
      totalDuration: '120',
      segments: [{
        depCityCode: fromCode, depCityName: fromCity, depStationCode: fromCode, depDateTime: `${date} 09:00:00`,
        arrCityCode: toCode, arrCityName: toCity, arrStationCode: toCode, arrDateTime: `${date} 11:00:00`,
        duration: '120', marketingTransportName: '测试航司', marketingTransportNo: flightNo
      }]
    }]
  });

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const sort = argument('--sort-type');
      const start = argument('--dep-date-start');
      if (failSort8 && sort === '8') {
        return { status: 1, message: '部分排序查询失败' };
      }
      if (sort === '8') {
        return { status: 0, data: { itemList: [makeItem('CAN', '广州', 'DLC', '大连', start, 310, 'CZ801')] } };
      }
      return { status: 0, data: { itemList: [makeItem('CAN', '广州', 'DLC', '大连', start, 620, 'CZ301')] } };
    }
  });

  try {
    const payload = {
      scope: 'domestic', dateMode: 'flexible',
      windowStart: '2026-12-26', windowEnd: '2026-12-28', stayDays: 2,
      origin: '广州', destination: '大连', trip: 'oneway',
      outTimeStart: '00:00', outTimeEnd: '23:59'
    };
    const firstRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    const firstData = await firstRes.json();
    assert.equal(firstRes.status, 200);
    assert.ok(firstData.coverage.completed < firstData.coverage.planned, `expected completed (${firstData.coverage.completed}) < planned (${firstData.coverage.planned})`);
    assert.ok(firstData.coverage.failed >= 1);

    failSort8 = false;
    const secondRes = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify(payload)
    });
    const secondData = await secondRes.json();
    assert.equal(secondRes.status, 200);
    assert.equal(secondData.coverage.completed, secondData.coverage.planned);
    assert.equal(secondData.results[0].totalPrice, 310);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('anchorAdvice rejects per-person price disguised as total price for multi-passenger trips', () => {
  const candidates = [
    { id: 'P1', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1350, perPerson: 675, fare: 1100, fees: 250, direct: true, journeyDuration: 2.5, duration: 2.5 },
    { id: 'P2', city: '成都', code: 'CTU', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1500, perPerson: 750, fare: 1200, fees: 300, direct: false, journeyDuration: 6, duration: 3 }
  ];
  const enriched = enrichAiCandidates(candidates);

  const disguisedPerPerson = anchorAdvice(
    [{ label: '少折腾', id: 'P1', reason: '只要 ¥675，直飞省心', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.deepEqual(disguisedPerPerson.corrections, [{ label: '少折腾', kind: 'reason' }]);
  assert.match(disguisedPerPerson.advice[0].reason, /直飞/);

  const explicitPerPerson = anchorAdvice(
    [{ label: '少折腾', id: 'P1', reason: '总价 ¥1,350（人均 ¥675），直飞 2.5 小时', source: 'ai' }],
    candidates, enriched, { focus: '' }
  );
  assert.deepEqual(explicitPerPerson.corrections, []);
  assert.equal(explicitPerPerson.advice[0].reason, '总价 ¥1,350（人均 ¥675），直飞 2.5 小时');
});

test('a failed user-state replacement leaves no temporary copy of travel history', async () => {
  const { mkdir, mkdtemp, readdir, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-state-write-'));
  const userStatePath = join(directory, 'user-state.json');
  await mkdir(userStatePath);
  const { server, url } = await startServer({ host: '127.0.0.1', port: 0, userStatePath });
  try {
    const response = await fetch(`${url}/api/user-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ visited: ['XMN'] })
    });
    assert.equal(response.ok, false);
    assert.deepEqual(await readdir(directory), ['user-state.json']);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('user-state returns HTTP 413 when payload exceeds max bytes and keeps existing state intact', async () => {
  const { mkdtemp, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const directory = await mkdtemp(join(tmpdir(), 'flywhere-user-state-limit-'));
  const userStatePath = join(directory, 'user-state.json');

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    userStatePath,
    userStateMaxBytes: 512
  });

  try {
    const okRes = await fetch(`${url}/api/user-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ visited: ['XMN'], origin: '广州 · 白云' })
    });
    assert.equal(okRes.status, 200);

    const tooLargeRes = await fetch(`${url}/api/user-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        visited: ['CTU'],
        origin: 'x'.repeat(800)
      })
    });
    assert.equal(tooLargeRes.status, 413);

    const afterRes = await fetch(`${url}/api/user-state`);
    const afterData = await afterRes.json();
    assert.deepEqual(afterData.visited, ['XMN']);
    assert.equal(afterData.origin, '广州 · 白云');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});

test('frontend helpers resolve single-airport cities, evict oldest history within budget, and compute overnight hotel dates', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const extractFn = name => {
    const match = html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  };
  const context = {
    TextEncoder,
    HISTORY_LIMIT: 12,
    USER_HISTORY_MAX_BYTES: 1024,
    activeSearch: { trip: 'round' },
    originOptions: [
      { value: '广州 · 白云', legacyValue: '广州 · CAN · 白云', city: '广州', code: 'CAN', airport: '白云' },
      { value: '北京 · 全部机场', city: '北京', code: '', airport: '' },
      { value: '北京 · 首都', legacyValue: '北京 · PEK · 首都', city: '北京', code: 'PEK', airport: '首都' }
    ]
  };
  vm.runInNewContext(
    `${extractFn('utf8ByteLength')}\n${extractFn('trimHistoryToBudget')}\n${extractFn('resolveOrigin')}\n${extractFn('hotelStayDates')}`,
    context
  );

  assert.equal(context.resolveOrigin('广州').value, '广州 · 白云');
  assert.equal(context.resolveOrigin('广州').city, '广州');
  assert.equal(context.resolveOrigin('广州 · 全部机场').value, '广州 · 白云');
  assert.equal(context.resolveOrigin('北京 · 全部机场').value, '北京 · 全部机场');

  const trimmed = context.trimHistoryToBudget([
    { id: 'newest', query: {}, results: [{ note: 'a'.repeat(400) }] },
    { id: 'older', query: {}, results: [{ note: 'b'.repeat(400) }] },
    { id: 'oldest', query: {}, results: [{ note: 'c'.repeat(400) }] }
  ]);
  assert.ok(trimmed.length < 3);
  assert.equal(trimmed[0].id, 'newest');

  const stay = item => JSON.parse(JSON.stringify(context.hotelStayDates(item)));
  // Early-morning arrival (01:00 next day) still needs departure-night hotel
  assert.deepEqual(
    stay({ date: '2026-12-18', outArrivalDate: '2026-12-19', outArr: '01:00', backDate: '2026-12-21' }),
    { checkIn: '2026-12-18', checkOut: '2026-12-21' }
  );
  // Daytime arrival (07:30 next day) checks in on arrival date
  assert.deepEqual(
    stay({ date: '2026-12-18', outArrivalDate: '2026-12-19', outArr: '07:30', backDate: '2026-12-21' }),
    { checkIn: '2026-12-19', checkOut: '2026-12-21' }
  );
  // Same-day arrival uses departure date
  assert.deepEqual(
    stay({ date: '2026-12-18', outArrivalDate: '2026-12-18', outArr: '14:30', backDate: '2026-12-21' }),
    { checkIn: '2026-12-18', checkOut: '2026-12-21' }
  );
});

test('international flexible search does not report full completion when destinations fail inside sample dates', { timeout: 25000 }, async () => {
  const okCities = new Map([
    ['TYO', '东京'], ['OSA', '大阪'], ['SEL', '首尔'], ['SIN', '新加坡'],
    ['BKK', '曼谷'], ['KUL', '吉隆坡'], ['HKG', '香港']
  ]);
  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const argument = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
      const dest = argument('--destination');
      const date = argument('--dep-date');
      if (!okCities.has(dest)) {
        return { status: 1, message: '目的地查询失败' };
      }
      return {
        status: 0,
        data: {
          itemList: [{
            ticketPrice: 1200,
            taxFee: 300,
            journeys: [{
              journeyType: '直达',
              totalDuration: '180',
              segments: [{
                depCityCode: 'CAN', depCityName: '广州', depStationCode: 'CAN',
                arrCityCode: dest, arrCityName: okCities.get(dest), arrStationCode: dest,
                depDateTime: `${date} 09:00:00`, arrDateTime: `${date} 12:00:00`,
                duration: '180', marketingTransportName: '测试航司', marketingTransportNo: 'IT101'
              }]
            }]
          }]
        }
      };
    }
  });

  try {
    const res = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'international', dateMode: 'flexible',
        windowStart: '2026-12-28', windowEnd: '2026-12-29',
        origin: '广州', destination: 'all', trip: 'oneway',
        outTimeStart: '00:00', outTimeEnd: '23:59'
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.ok(data.results.length > 0);
    assert.ok(data.coverage.completed < data.coverage.planned, `expected completed (${data.coverage.completed}) < planned (${data.coverage.planned})`);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('anchorAdvice rejects phrases like 总价低至 ¥600 when candidate price is ¥1,350', () => {
  const candidates = [
    { id: 'L1', city: '天津', code: 'TSN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 600, perPerson: 300, fare: 250, fees: 50, direct: false, journeyDuration: 6, duration: 3 },
    { id: 'L2', city: '厦门', code: 'XMN', date: '2026-12-18', backDate: '2026-12-20', totalPrice: 1350, perPerson: 675, fare: 575, fees: 100, direct: true, journeyDuration: 2.5, duration: 2.5 }
  ];
  const enriched = enrichAiCandidates(candidates);

  for (const badReason of [
    '总价低至 ¥600，直飞省心',
    '低价 ¥600',
    '最低价 ¥600',
    '性价比高总价仅 ¥600',
    '人均 ¥1,350',
    '机票总价 ¥575'
  ]) {
    const res = anchorAdvice(
      [{ label: '少折腾', id: 'L2', reason: badReason, source: 'ai' }],
      candidates, enriched, { focus: '' }
    );
    assert.deepEqual(res.corrections, [{ label: '少折腾', kind: 'reason' }], `expected rejection for: ${badReason}`);
  }

  for (const goodReason of [
    '直飞 2.5 小时，比最低价 ¥600 贵 ¥750',
    '人均 ¥675，直飞 2.5 小时',
    '机票总价 ¥1,350，直飞省心',
    '票面 ¥575，税费 ¥100'
  ]) {
    const goodRes = anchorAdvice(
      [{ label: '少折腾', id: 'L2', reason: goodReason, source: 'ai' }],
      candidates, enriched, { focus: '' }
    );
    assert.deepEqual(goodRes.corrections, [], `expected acceptance for: ${goodReason}`);
  }
});

test('resolvePinnedItems, togglePinned, and removePinned prevent same-date swap, hidden quota lock, and double-click unpin', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const extractFn = name => {
    const match = html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  };

  let maxBudget = 2000;
  const flights = [
    { id: 'dec18-cheap', code: 'XMN', city: '厦门', date: '2026-12-18', backDate: '2026-12-21', totalPrice: 600, direct: false },
    { id: 'jan08-cheap', code: 'XMN', city: '厦门', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 500, direct: false },
    { id: 'jan08-exp', code: 'XMN', city: '厦门', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 1100, direct: true },
    { id: 'hgh-exp', code: 'HGH', city: '杭州', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 1150, direct: true },
    { id: 'cgo-exp', code: 'CGO', city: '郑州', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 1180, direct: true },
    { id: 'tsn-500', code: 'TSN', city: '天津', date: '2027-01-08', backDate: '2027-01-11', totalPrice: 500, direct: true }
  ];
  const aiNoteEl = { textContent: '' };
  const context = {
    liveResults: flights,
    pinnedItems: [{ code: 'XMN', id: 'jan08-exp' }],
    resultId: item => item.id,
    matchesFiltersWithoutDate: item => item.totalPrice <= maxBudget,
    filteredResults: () => flights.filter(item => item.totalPrice <= maxBudget),
    destinationSummaries: rows => {
      const byCode = new Map();
      for (const item of rows) {
        if (!byCode.has(item.code) || item.totalPrice < byCode.get(item.code).totalPrice) {
          byCode.set(item.code, { ...item, optionCount: rows.filter(r => r.code === item.code).length });
        }
      }
      return [...byCode.values()];
    },
    render: () => {},
    $: id => (id === 'aiNote' ? aiNoteEl : { textContent: '' })
  };
  vm.runInNewContext(
    `${extractFn('resolvePinnedItems')}\n${extractFn('togglePinned')}\n${extractFn('removePinned')}`,
    context
  );

  let resolved = JSON.parse(JSON.stringify(context.resolvePinnedItems()));
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'jan08-exp');
  assert.equal(resolved[0].totalPrice, 1100);

  // Lower budget to 700: ¥1,100 direct is filtered out, must NOT swap across dates OR to same-date ¥500 connecting
  maxBudget = 700;
  resolved = JSON.parse(JSON.stringify(context.resolvePinnedItems()));
  assert.equal(resolved.length, 0);

  // Raise budget back to 1200: ¥1,100 direct returns intact
  maxBudget = 1200;
  resolved = JSON.parse(JSON.stringify(context.resolvePinnedItems()));
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].id, 'jan08-exp');

  // 3 hidden pinned items must NOT block pinning a visible item; removePinned deletes in one call
  context.pinnedItems = [
    { code: 'XMN', id: 'jan08-exp' },
    { code: 'HGH', id: 'hgh-exp' },
    { code: 'CGO', id: 'cgo-exp' }
  ];
  maxBudget = 700;
  context.togglePinned('TSN', 'tsn-500');
  assert.deepEqual(JSON.parse(JSON.stringify(context.pinnedItems)), [{ code: 'TSN', id: 'tsn-500' }]);
  assert.equal(aiNoteEl.textContent, '');
  context.removePinned('TSN');
  assert.deepEqual(JSON.parse(JSON.stringify(context.pinnedItems)), []);
});

test('trimHistoryToBudget and saveHistoryRecords preserve existing history when single record exceeds max size', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const extractFn = name => {
    const match = html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  };

  const old1 = { id: 'old1', query: {}, results: [{ note: 'a'.repeat(100) }] };
  const old2 = { id: 'old2', query: {}, results: [{ note: 'b'.repeat(100) }] };
  const giant = { id: 'giant', query: {}, results: [{ note: 'x'.repeat(1200) }] };
  const store = new Map([['flymap.query-history.v1', JSON.stringify([old1, old2])]]);
  const aiNoteEl = { textContent: '' };
  let persistCalls = 0;

  const context = {
    TextEncoder,
    HISTORY_KEY: 'flymap.query-history.v1',
    HISTORY_LIMIT: 12,
    USER_HISTORY_MAX_BYTES: 1024,
    historyCache: [old1, old2],
    historyDirty: false,
    location: { protocol: 'http:' },
    localStorage: {
      getItem: key => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, value)
    },
    persistUserState: () => {
      persistCalls++;
      return Promise.resolve();
    },
    renderHistory: () => {},
    $: id => (id === 'aiNote' ? aiNoteEl : { textContent: '' })
  };
  vm.runInNewContext(
    `${extractFn('utf8ByteLength')}\n${extractFn('trimHistoryToBudget')}\n${extractFn('saveHistoryRecords')}`,
    context
  );

  const trimmed = JSON.parse(JSON.stringify(context.trimHistoryToBudget([giant, old1, old2])));
  assert.deepEqual(trimmed.map(item => item.id), ['old1', 'old2']);

  const saved = context.saveHistoryRecords([giant, old1, old2]);
  assert.equal(saved, false);
  assert.equal(persistCalls, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(context.historyCache)).map(item => item.id), ['old1', 'old2']);
  assert.deepEqual(JSON.parse(store.get('flymap.query-history.v1')).map(item => item.id), ['old1', 'old2']);
  assert.match(aiNoteEl.textContent, /过大/);
});

test('resetAiAdviceState clears pending and completed advice notes but preserves newer notices', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const note = { textContent: '' };
  const context = {
    $: id => id === 'aiNote' ? note : { value: '1', checked: false },
    aiAdviceLoading: false, aiRequestSeq: 0, aiAdviceController: null, lastAiAdviceNote: '',
    activeSearch: {}, selectedDateFilter: '', weatherByCode: {},
    settingsState: { aiMode: 'api', hasAiApiKey: true },
    filteredResults: () => [{ id: 'sha' }],
    aiFocusLabel: () => '均衡推荐', isPresetFocus: () => true, activeModel: () => 'test',
    mapIsVisible: () => false, renderAiAdvice() {}, syncAiRankButton() {}, saveCurrentSearch() {},
    AbortController, fetch: async () => Response.json({ advice: [{ id: 'sha' }] })
  };
  const functions = ['setAiAdviceNote', 'resetAiAdviceState', 'requestAiAdvice'].map(name => {
    const match = html.match(new RegExp(`(?:async )?function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  });
  vm.runInNewContext(functions.join('\n'), context);

  const pending = context.requestAiAdvice('');
  assert.match(note.textContent, /正在按/);
  context.selectedDateFilter = '2027-01-08';
  context.resetAiAdviceState();
  assert.equal(note.textContent, '');
  await pending;
  assert.equal(note.textContent, '');

  await context.requestAiAdvice('');
  assert.match(note.textContent, /已基于/);
  context.resetAiAdviceState();
  assert.equal(note.textContent, '');

  await context.requestAiAdvice('');
  note.textContent = '保存查询记录失败';
  context.resetAiAdviceState();
  assert.equal(note.textContent, '保存查询记录失败');
});

test('restoreHistoryWithAdvice discards AI advice when any recommended city is excluded by current filters', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const extractFn = name => {
    const match = html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  };

  const results = [
    { id: 'xmn-1', code: 'XMN', city: '厦门', totalPrice: 800 },
    { id: 'tsn-1', code: 'TSN', city: '天津', totalPrice: 600 }
  ];
  const visitedCodes = new Set(['XMN']);
  let unvisitedOnly = true;
  const context = {
    aiAdvice: null,
    resetAiAdviceState: () => { context.aiAdvice = null; },
    restoreHistory: () => {},
    filteredResults: () => results.filter(item => !unvisitedOnly || !visitedCodes.has(item.code)),
    resultId: item => item.id,
    render: () => {}
  };
  vm.runInNewContext(extractFn('restoreHistoryWithAdvice'), context);

  const savedRecord = {
    aiAdvice: {
      summary: '推荐去厦门',
      advice: [
        { label: '优先考虑', id: 'xmn-1' },
        { label: '最省钱', id: 'tsn-1' }
      ]
    }
  };
  context.restoreHistoryWithAdvice(savedRecord);
  assert.equal(context.aiAdvice, null);

  unvisitedOnly = false;
  context.restoreHistoryWithAdvice(savedRecord);
  assert.equal(context.aiAdvice.advice.length, 2);
});

test('domestic partial search failure exposes incomplete flag and coverageDescription reports accurate units', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const extractFn = name => {
    const match = html.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\s{4}\\}`));
    assert.ok(match, `missing function ${name}`);
    return match[0];
  };

  const covContext = {
    searchCoverage: { phase: 'flexible', completed: 0, planned: 4 },
    searchIncomplete: true,
    isInternationalExploration: () => true
  };
  vm.runInNewContext(extractFn('coverageDescription'), covContext);
  assert.match(covContext.coverageDescription(), /0\/4 个日期窗口查询/);
  assert.doesNotMatch(covContext.coverageDescription(), /热门目的地/);

  covContext.searchCoverage = { phase: 'weekend', completed: 2, planned: 4 };
  covContext.isInternationalExploration = () => false;
  assert.match(covContext.coverageDescription(), /2\/4 个周末窗口查询/);

  covContext.searchCoverage = null;
  covContext.searchIncomplete = true;
  assert.match(covContext.coverageDescription(), /部分航线查询未完成/);

  const { server, url } = await startServer({
    host: '127.0.0.1',
    port: 0,
    flyaiRunner: async ({ args }) => {
      const sortIdx = args.indexOf('--sort-type');
      const sortType = sortIdx >= 0 ? args[sortIdx + 1] : '';
      if (sortType === '8') {
        return { status: 1, message: '部分排序查询失败' };
      }
      return {
        status: 0,
        data: {
          itemList: [{
            ticketPrice: 500,
            taxFee: 50,
            journeys: [{
              journeyType: '直达',
              totalDuration: '180',
              segments: [{
                depCityCode: 'CAN',
                depCityName: '广州',
                depStationCode: 'CAN',
                arrCityCode: 'TSN',
                arrCityName: '天津',
                arrStationCode: 'TSN',
                depDateTime: '2026-12-20 09:00:00',
                arrDateTime: '2026-12-20 12:00:00',
                duration: '180',
                marketingTransportName: '测试航司',
                marketingTransportNo: 'CZ101'
              }]
            }]
          }]
        }
      };
    }
  });

  try {
    const res = await fetch(`${url}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        scope: 'domestic',
        dateMode: 'fixed',
        origin: '广州',
        originAirport: 'CAN',
        destination: '天津',
        trip: 'oneway',
        depDate: '2026-12-20',
        outTimeStart: '08:00',
        outTimeEnd: '13:00'
      })
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.ok(data.results.length > 0);
    assert.equal(data.incomplete, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
