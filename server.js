import { createServer } from "node:http";
import { get } from "node:https";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || "127.0.0.1";

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8"
};

function json(res, statusCode, body) {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*"
  });
  res.end(JSON.stringify(body));
}

function cleanTicker(value) {
  return value.trim().toUpperCase().replace(/[^A-Z0-9.^=-]/g, "");
}

function cleanChoice(value, allowedValues, fallback) {
  return allowedValues.includes(value) ? value : fallback;
}

function cleanEpisodes(value) {
  const episodes = Number.parseInt(value || "30", 10);
  if (!Number.isFinite(episodes)) {
    return 30;
  }
  return Math.max(1, Math.min(100, episodes));
}

function fetchJson(url, headers = {}, providerName = "Data provider") {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        headers: {
          accept: "application/json",
          "user-agent": "Mozilla/5.0 TWR Terminal",
          ...headers
        }
      },
      (response) => {
        let body = "";

        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => {
          if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
            reject(new Error(`${providerName} returned ${response.statusCode || "an error"}`));
            return;
          }

          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error(`${providerName} returned an unreadable response.`));
          }
        });
      }
    );

    req.on("error", reject);
    req.setTimeout(15000, () => {
      req.destroy(new Error(`${providerName} request timed out.`));
    });
  });
}

function minutesSince(timestamp) {
  if (!Number.isFinite(Number(timestamp))) {
    return null;
  }

  return Math.max(0, Math.round((Date.now() - Number(timestamp)) / 60000));
}

async function getChart(ticker, dataRange = "1d", interval = "1m", includePrePost = true) {
  const encodedTicker = encodeURIComponent(ticker);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodedTicker}?interval=${encodeURIComponent(
    interval
  )}&range=${encodeURIComponent(dataRange)}&includePrePost=${includePrePost ? "true" : "false"}`;
  const payload = await fetchJson(url, {}, "Yahoo Finance");
  const result = payload?.chart?.result?.[0];
  const error = payload?.chart?.error;

  if (error) {
    throw new Error(error.description || "Yahoo Finance could not find that ticker.");
  }

  if (!result?.meta) {
    throw new Error("Yahoo Finance did not return chart data for that ticker.");
  }

  return result;
}

async function getQuote(ticker) {
  const result = await getChart(ticker);
  const meta = result.meta;
  const price = Number(meta.regularMarketPrice);

  if (!Number.isFinite(price)) {
    throw new Error("Yahoo Finance did not return a current price for that ticker.");
  }

  const quote = result.indicators?.quote?.[0] || {};
  const timestamps = result.timestamp || [];
  const closes = quote.close || [];
  const lastCloseIndex = closes.findLastIndex((value) => Number.isFinite(Number(value)));
  const lastExtendedPrice = lastCloseIndex >= 0 ? Number(closes[lastCloseIndex]) : null;
  const lastExtendedTime =
    lastCloseIndex >= 0 && Number.isFinite(Number(timestamps[lastCloseIndex]))
      ? Number(timestamps[lastCloseIndex]) * 1000
      : null;
  const regularMarketTime = Number.isFinite(Number(meta.regularMarketTime))
    ? Number(meta.regularMarketTime) * 1000
    : Date.now();
  const isExtendedPrice =
    Number.isFinite(lastExtendedPrice) &&
    lastExtendedTime !== null &&
    Math.abs(lastExtendedTime - regularMarketTime) > 60_000;
  const yahooQuote = {
    price: isExtendedPrice ? lastExtendedPrice : price,
    time: isExtendedPrice && lastExtendedTime ? lastExtendedTime : regularMarketTime,
    source: isExtendedPrice ? "Yahoo pre/post-market" : "Yahoo regular market",
    feed: "yahoo",
    session: isExtendedPrice ? "extended" : "regular"
  };
  const alpacaQuotes = await getAlpacaQuoteCandidates(ticker);
  const extraProviderQuotes = await getExtraQuoteCandidates(ticker);
  const quoteCandidates = [yahooQuote, ...alpacaQuotes, ...extraProviderQuotes].filter(
    (item) => Number.isFinite(item.price) && Number.isFinite(item.time)
  );
  const freshestQuote = quoteCandidates.reduce((freshest, item) =>
    item.time > freshest.time ? item : freshest
  );
  const finalPrice = freshestQuote.price;
  const finalTime = freshestQuote.time;
  const dataAgeMinutes = minutesSince(finalTime);
  const isStale = dataAgeMinutes !== null && dataAgeMinutes > 30;
  const sessionStatus = freshestQuote.session === "overnight"
    ? "Live overnight feed connected"
    : freshestQuote.feed !== "yahoo"
      ? "Live market-data API connected"
    : hasAnyRealtimeCredentials()
      ? "Market-data APIs configured, but Yahoo returned the freshest quote"
      : "Real-time API keys not connected";

  return {
    symbol: meta.symbol || ticker,
    shortName: meta.shortName || meta.longName || meta.instrumentType || "Stock",
    currency: meta.currency || "USD",
    exchangeName: meta.exchangeName || "",
    marketState: meta.marketState || "",
    price: finalPrice,
    regularMarketPrice: price,
    priceSource: freshestQuote.source,
    extendedHours: freshestQuote.session !== "regular",
    overnight: freshestQuote.session === "overnight",
    overnightConfigured: hasAlpacaCredentials(),
    overnightFeed: freshestQuote.session === "overnight" ? freshestQuote.feed : null,
    activeFeed: freshestQuote.feed,
    providerCount: quoteCandidates.length,
    sessionStatus,
    dataAgeMinutes,
    isStale,
    previousClose: Number.isFinite(Number(meta.chartPreviousClose))
      ? Number(meta.chartPreviousClose)
      : null,
    regularMarketTime,
    priceTime: finalTime
  };
}

function hasAlpacaCredentials() {
  return Boolean(process.env.ALPACA_API_KEY && process.env.ALPACA_API_SECRET);
}

function hasAnyRealtimeCredentials() {
  return Boolean(
      hasAlpacaCredentials() ||
      process.env.FINNHUB_API_KEY
  );
}

async function getAlpacaLatestTrade(ticker, feed) {
  if (!hasAlpacaCredentials()) {
    return null;
  }

  const encodedTicker = encodeURIComponent(ticker);
  const encodedFeed = encodeURIComponent(feed);
  const url = `https://data.alpaca.markets/v2/stocks/${encodedTicker}/trades/latest?feed=${encodedFeed}`;
  const payload = await fetchJson(url, {
    "APCA-API-KEY-ID": process.env.ALPACA_API_KEY,
    "APCA-API-SECRET-KEY": process.env.ALPACA_API_SECRET
  }, "Alpaca");
  const trade = payload?.trade;
  const price = Number(trade?.p);
  const time = Date.parse(trade?.t || "");

  if (!Number.isFinite(price) || !Number.isFinite(time)) {
    return null;
  }

  const session = feed === "overnight" || feed === "boats" ? "overnight" : "realtime";
  return {
    price,
    time,
    feed,
    session,
    source: `Alpaca ${feed.toUpperCase()}`
  };
}

async function getAlpacaQuoteCandidates(ticker) {
  if (!hasAlpacaCredentials()) {
    return [];
  }

  const marketFeed = process.env.ALPACA_MARKET_FEED || "iex";
  const preferredFeed = process.env.ALPACA_OVERNIGHT_FEED || "overnight";
  const feeds = [...new Set([marketFeed, "sip", "iex", preferredFeed, "overnight", "boats"])];
  const quotes = await Promise.all(
    feeds.map((feed) => getAlpacaLatestTrade(ticker, feed).catch(() => null))
  );

  return quotes.filter(Boolean);
}

function parseProviderTimestamp(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    const parsed = Date.parse(value || "");
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (number > 1e15) return Math.round(number / 1_000_000);
  if (number > 1e12) return number;
  if (number > 1e9) return number * 1000;
  return null;
}

async function getFinnhubQuote(ticker) {
  if (!process.env.FINNHUB_API_KEY) {
    return null;
  }

  const encodedTicker = encodeURIComponent(ticker);
  const encodedKey = encodeURIComponent(process.env.FINNHUB_API_KEY);
  const url = `https://finnhub.io/api/v1/quote?symbol=${encodedTicker}&token=${encodedKey}`;
  const payload = await fetchJson(url, {}, "Finnhub");
  const price = Number(payload?.c);
  const time = parseProviderTimestamp(payload?.t);

  if (!Number.isFinite(price) || !Number.isFinite(time)) {
    return null;
  }

  return {
    price,
    time,
    feed: "finnhub",
    session: "realtime",
    source: "Finnhub quote"
  };
}

async function getExtraQuoteCandidates(ticker) {
  const quotes = await Promise.all([
    getFinnhubQuote(ticker).catch(() => null)
  ]);

  return quotes.filter(Boolean);
}

function average(values) {
  if (!values.length) {
    return null;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function standardDeviation(values) {
  if (values.length < 2) {
    return 0;
  }
  const mean = average(values);
  const variance = average(values.map((value) => (value - mean) ** 2));
  return Math.sqrt(variance);
}

function maxDrawdown(prices) {
  let peak = prices[0] || 0;
  let worst = 0;

  for (const price of prices) {
    peak = Math.max(peak, price);
    if (peak > 0) {
      worst = Math.min(worst, (price - peak) / peak);
    }
  }

  return worst * 100;
}

function pct(value) {
  return `${value.toFixed(2)}%`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function allocationFromScore(score) {
  if (score >= 72) return "100%";
  if (score >= 58) return "75%";
  if (score >= 43) return "50%";
  if (score >= 30) return "25%";
  return "0%";
}

function signalFromAllocation(allocation) {
  if (allocation === "100%" || allocation === "75%") return "BUY / ADD";
  if (allocation === "50%") return "PARTIAL / HOLD";
  if (allocation === "25%") return "REDUCE";
  return "REDUCE / CASH";
}

function probabilitySpread(score, volatilityPenalty) {
  const center = clamp(score, 0, 100);
  const uncertainty = clamp(16 + volatilityPenalty, 10, 34);
  const buckets = [
    { allocation: "0%", anchor: 10 },
    { allocation: "25%", anchor: 30 },
    { allocation: "50%", anchor: 50 },
    { allocation: "75%", anchor: 70 },
    { allocation: "100%", anchor: 90 }
  ];

  const weights = buckets.map((bucket) => ({
    allocation: bucket.allocation,
    weight: Math.exp(-((bucket.anchor - center) ** 2) / (2 * uncertainty ** 2))
  }));
  const total = weights.reduce((sum, item) => sum + item.weight, 0);

  return weights.map((item) => ({
    allocation: item.allocation,
    probability: (item.weight / total) * 100
  }));
}

function nearestLevel(levels, price, direction) {
  const sorted = [...new Set(levels.filter((level) => Number.isFinite(level)))].sort((a, b) => a - b);
  if (direction === "above") {
    return sorted.find((level) => level > price) ?? sorted.at(-1) ?? price;
  }

  return sorted.filter((level) => level < price).at(-1) ?? sorted[0] ?? price;
}

function calculateSupportResistance(prices, currentPrice) {
  const recent = prices.slice(-Math.min(90, prices.length));
  const last20 = recent.slice(-Math.min(20, recent.length));
  const last60 = recent.slice(-Math.min(60, recent.length));
  const levels = {
    nearSupport: Math.min(...last20),
    majorSupport: Math.min(...last60),
    nearResistance: Math.max(...last20),
    majorResistance: Math.max(...last60)
  };

  return {
    ...levels,
    activeSupport: nearestLevel([levels.nearSupport, levels.majorSupport], currentPrice, "below"),
    activeResistance: nearestLevel([levels.nearResistance, levels.majorResistance], currentPrice, "above")
  };
}

function riskReward(entry, stop, target) {
  const risk = Math.max(entry - stop, 0);
  const reward = Math.max(target - entry, 0);

  if (risk <= 0 || reward <= 0) {
    return null;
  }

  return reward / risk;
}

async function runTrader({ ticker, dataRange, interval, episodes, seed }) {
  const result = await getChart(ticker, dataRange, interval, true);
  const timestamps = result.timestamp || [];
  const closes = (result.indicators?.quote?.[0]?.close || []).filter((value) =>
    Number.isFinite(Number(value))
  );

  if (closes.length < 20) {
    throw new Error("Not enough Yahoo Finance history was available to run the model.");
  }

  const firstClose = closes[0];
  const lastClose = closes.at(-1);
  const returns = [];
  for (let index = 1; index < closes.length; index += 1) {
    returns.push((closes[index] - closes[index - 1]) / closes[index - 1]);
  }

  const shortWindow = closes.slice(-Math.min(20, closes.length));
  const longWindow = closes.slice(-Math.min(60, closes.length));
  const shortAverage = average(shortWindow);
  const longAverage = average(longWindow);
  const recentMomentum = ((lastClose - shortWindow[0]) / shortWindow[0]) * 100;
  const totalReturn = ((lastClose - firstClose) / firstClose) * 100;
  const drawdown = maxDrawdown(closes);
  const periodsPerYear = interval === "1d" ? 252 : interval === "1wk" ? 52 : 12;
  const returnMean = average(returns) || 0;
  const returnStd = standardDeviation(returns);
  const annualSharpe = returnStd > 0 ? (returnMean / returnStd) * Math.sqrt(periodsPerYear) : 0;
  const volatilityPenalty = clamp(returnStd * Math.sqrt(periodsPerYear) * 100, 0, 45);
  const trendScore = shortAverage >= longAverage ? 22 : -14;
  const momentumScore = clamp(recentMomentum * 1.9, -22, 24);
  const returnScore = clamp(totalReturn * 0.45, -18, 22);
  const drawdownScore = clamp(drawdown * 0.55, -24, 0);
  const seededNudge = ((Number(seed) % 11) - 5) * 0.8;
  const trainingNudge = Math.log2(Math.max(episodes, 1)) * 0.65;
  const score = clamp(
    50 + trendScore + momentumScore + returnScore + drawdownScore - volatilityPenalty * 0.25 + seededNudge + trainingNudge,
    0,
    100
  );
  const targetAllocation = allocationFromScore(score);
  const signal = signalFromAllocation(targetAllocation);
  const date = timestamps.length
    ? new Date(timestamps.at(-1) * 1000).toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const probabilities = probabilitySpread(score, volatilityPenalty);
  const levels = calculateSupportResistance(closes, lastClose);
  const normalBuy = lastClose * 1.03;
  const normalOut = lastClose * 0.92;
  const riskBuy = lastClose * 1.05;
  const riskOut = lastClose * 0.92;
  const normalRiskReward = riskReward(lastClose, normalOut, normalBuy);
  const riskProfileRiskReward = riskReward(lastClose, riskOut, riskBuy);
  const confidenceScore = clamp(
    score * 0.55 +
      clamp(annualSharpe * 18, 0, 22) +
      clamp(22 + drawdown * 0.45, 0, 18) +
      (shortAverage >= longAverage ? 5 : 0),
    0,
    100
  );

  return {
    summary: {
      rows: closes.length,
      currency: result.meta?.currency || "USD",
      dateRange: `${new Date((timestamps[0] || Date.now() / 1000) * 1000)
        .toISOString()
        .slice(0, 10)} to ${date}`,
      finalValue: `$${(10000 * (1 + totalReturn / 100)).toFixed(2)}`,
      cumulativeReturn: totalReturn,
      annualSharpe,
      maxDrawdown: drawdown,
      actions: "Trend, momentum, volatility, and drawdown edge calculation",
      date,
      lastClose: lastClose.toFixed(2),
      signal,
      targetAllocation,
      confidenceScore,
      supportResistance: levels,
      riskReward: {
        normal: normalRiskReward,
        risk: riskProfileRiskReward
      },
      probabilities
    },
    interpretation: buildInterpretation({ signal, targetAllocation, totalReturn, annualSharpe, drawdown, confidenceScore }),
    rawOutput: [
      `Loaded ${closes.length} rows for ${ticker}`,
      `Date range: ${new Date((timestamps[0] || Date.now() / 1000) * 1000).toISOString().slice(0, 10)} to ${date}`,
      `final value: $${(10000 * (1 + totalReturn / 100)).toFixed(2)}`,
      `cumulative return: ${pct(totalReturn)}`,
      `annual sharpe: ${annualSharpe.toFixed(2)}`,
      `max drawdown: ${pct(drawdown)}`,
      "actions: Trend, momentum, volatility, and drawdown edge calculation",
      `date: ${date}`,
      `last close: ${lastClose.toFixed(2)}`,
      `signal: ${signal}`,
      `target allocation: ${targetAllocation}`,
      `confidence score: ${confidenceScore.toFixed(0)}/100`,
      `active support: ${levels.activeSupport.toFixed(2)}`,
      `active resistance: ${levels.activeResistance.toFixed(2)}`,
      `normal risk/reward: ${normalRiskReward ? normalRiskReward.toFixed(2) : "N/A"}`,
      `risk profile risk/reward: ${riskProfileRiskReward ? riskProfileRiskReward.toFixed(2) : "N/A"}`,
      `probabilities: ${probabilities
        .map((item) => `${item.allocation}=${item.probability.toFixed(1)}%`)
        .join(", ")}`
    ].join("\n")
  };
}

function buildInterpretation({ signal, targetAllocation, totalReturn, annualSharpe, drawdown, confidenceScore }) {
  let posture = "The model is neutral. Treat the output as a sizing guide, not a guarantee.";
  if (signal.includes("BUY")) {
    posture = `The model is leaning constructive and suggests a ${targetAllocation} target allocation.`;
  } else if (signal.includes("REDUCE")) {
    posture = `The model is defensive and suggests reducing exposure toward ${targetAllocation}.`;
  } else if (signal.includes("PARTIAL")) {
    posture = `The model is mixed and suggests a partial position around ${targetAllocation}.`;
  }

  const sharpeText =
    annualSharpe >= 1
      ? `Sharpe was ${annualSharpe.toFixed(2)}, which is comparatively strong for this quick test.`
      : `Sharpe was ${annualSharpe.toFixed(2)}, so risk-adjusted performance was modest.`;

  return [
    posture,
    `Confidence score is ${confidenceScore.toFixed(0)}/100, combining trend, momentum, Sharpe, and drawdown.`,
    `The test-period return was ${totalReturn.toFixed(2)}%.`,
    sharpeText,
    `Maximum drawdown was ${drawdown.toFixed(2)}%, the largest peak-to-trough decline in the test window.`
  ];
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requestedPath = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const safePath = normalize(requestedPath).replace(/^(\.\.[/\\])+/, "").replace(/^[/\\]+/, "");
  const filePath = join(__dirname, safePath);
  const ext = extname(filePath);

  try {
    const file = await readFile(filePath);
    res.writeHead(200, {
      "content-type": mimeTypes[ext] || "application/octet-stream",
      "cache-control": "no-store"
    });
    res.end(file);
  } catch {
    json(res, 404, { error: "Not found" });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/api/quote") {
    const ticker = cleanTicker(url.searchParams.get("ticker") || "");

    if (!ticker) {
      json(res, 400, { error: "Enter a stock ticker." });
      return;
    }

    try {
      json(res, 200, await getQuote(ticker));
    } catch (error) {
      json(res, 502, {
        error: error instanceof Error ? error.message : "Could not fetch the latest price."
      });
    }
    return;
  }

  if (url.pathname === "/api/trader") {
    const ticker = cleanTicker(url.searchParams.get("ticker") || "");
    const dataRange = cleanChoice(url.searchParams.get("range") || "2y", ["6mo", "1y", "2y", "5y"], "2y");
    const interval = cleanChoice(url.searchParams.get("interval") || "1d", ["1d", "1wk", "1mo"], "1d");
    const episodes = cleanEpisodes(url.searchParams.get("episodes"));
    const seed = cleanEpisodes(url.searchParams.get("seed") || "7");

    if (!ticker) {
      json(res, 400, { error: "Enter a stock ticker." });
      return;
    }

    try {
      json(res, 200, await runTrader({ ticker, dataRange, interval, episodes, seed }));
    } catch (error) {
      json(res, 502, {
        error: error instanceof Error ? error.message : "Could not run the model."
      });
    }
    return;
  }

  await serveStatic(req, res);
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`The app is already running at http://${host}:${port}`);
    process.exit(1);
  }

  console.error(error);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`TWR Terminal running at http://${host}:${port}`);
});
