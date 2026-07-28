"use strict";

/* ---------- Reveal animations ---------- */
const revealObserver = new IntersectionObserver((entries, observer) => {
  entries.forEach((entry) => {
    if (!entry.isIntersecting) return;
    entry.target.classList.add("visible");
    observer.unobserve(entry.target);
  });
}, { threshold: 0.12, rootMargin: "0px 0px -45px" });

document.querySelectorAll(".reveal").forEach((element) => revealObserver.observe(element));

/* ---------- Canonical token configuration ---------- */
const BUCK_TOKEN_ADDRESS =
  "0x5aCB54868D292443cAFC3Ce88496589F6b4F1E18";
const DEXSCREENER_PAIR_ID =
  "0xf1897bd1208447029208b1ec224cefd8abab6edcc62e8a54bc598a13d7b5978c";
const ORIENTATION_TOLERANCE = .55;

const CONFIG = Object.freeze({
  buckTokenAddress: BUCK_TOKEN_ADDRESS,
  dexscreenerPairId: DEXSCREENER_PAIR_ID,
  chainSlug: "robinhood",
  geckoNetworkId: "robinhood",
  historyAggregate: 15,
  historyLimit: 1000,
  orientationTolerance: ORIENTATION_TOLERANCE,
  refreshMs: 20000
});

/* ---------- Contract address copy + toast ---------- */
const contractButton = document.querySelector(".hero-ca");
const contractDisplay = contractButton.querySelector(".hero-ca-address");
const copyStatus = contractButton.querySelector(".hero-ca-copy");
const toast = document.querySelector(".toast");
let toastTimer;

const formatAddress = (address) => `${address.slice(0, 8)}...${address.slice(-6)}`;
contractDisplay.textContent = BUCK_TOKEN_ADDRESS;
contractDisplay.dataset.short = formatAddress(BUCK_TOKEN_ADDRESS);

const copyContractAddress = async () => {
  try {
    await navigator.clipboard.writeText(BUCK_TOKEN_ADDRESS);
  } catch {
    const temporaryInput = document.createElement("textarea");
    temporaryInput.value = BUCK_TOKEN_ADDRESS;
    temporaryInput.setAttribute("readonly", "");
    temporaryInput.style.position = "fixed";
    temporaryInput.style.opacity = "0";
    document.body.appendChild(temporaryInput);
    temporaryInput.select();
    document.execCommand("copy");
    temporaryInput.remove();
  }

  window.clearTimeout(toastTimer);
  toast.classList.add("show");
  toast.textContent = "Contract address copied!";
  copyStatus.textContent = "Copied";
  toastTimer = window.setTimeout(() => {
    toast.classList.remove("show");
    copyStatus.textContent = "Copy";
  }, 1500);
};

contractButton.addEventListener("click", copyContractAddress);

/* ---------- Dexscreener pair resolution, summary, and real chart ---------- */
const DEX_API_URL =
  `https://api.dexscreener.com/latest/dex/pairs/${CONFIG.chainSlug}/${CONFIG.dexscreenerPairId}`;
const GECKO_TOKEN_POOLS_URL =
  `https://api.geckoterminal.com/api/v2/networks/${CONFIG.geckoNetworkId}/tokens/${CONFIG.buckTokenAddress}/pools?include=base_token,quote_token&page=1`;
const marketSymbol = document.querySelector("#market-symbol");
const marketNetwork = document.querySelector("#market-network");
const lineChart = document.querySelector("#pongo-line-chart");
const chartSvg = document.querySelector("#pongo-line-chart-svg");
const chartGrid = chartSvg.querySelector(".chart-grid");
const chartArea = chartSvg.querySelector(".chart-area");
const chartLine = chartSvg.querySelector(".chart-line");
const chartAxisLabels = chartSvg.querySelector(".chart-axis-labels");
const chartCurrentPrice = chartSvg.querySelector(".chart-current-price");
const chartCrosshair = chartSvg.querySelector(".chart-crosshair");
const chartHitArea = chartSvg.querySelector(".chart-hit-area");
const chartTooltip = document.querySelector("#chart-tooltip");
const chartAccessibleSummary = document.querySelector("#chart-accessible-summary");
const chartWaiting = document.querySelector("#chart-waiting");
const chartStateMessage = chartWaiting.querySelector(".chart-state-message");
const chartRetry = document.querySelector("#chart-retry");
const chartStatus = document.querySelector("#chart-status");
const marketStats = Object.fromEntries(
  [...document.querySelectorAll("[data-stat]")].map((element) => [element.dataset.stat, element])
);
let selectedPair = null;
let marketRefreshInterval = null;
let marketRequestController = null;
let isMarketRequestInFlight = false;
let historyRequestController = null;
let historyRequestedDexscreenerPairId = null;
let historicalPoolAddress = null;
let historicalPoolBuckSide = null;
let historicalCounterTokenAddress = null;
let chartPoints = [];
let renderedChartPoints = [];
let chartRenderFrame = null;
let chartPanFrame = null;
let chartYAxis = null;
let pinChartToLatest = true;
let chartDragStartX = 0;
let chartDragStartScroll = 0;
let isChartDragging = false;
const historyCache = new Map();

const safeNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const formatUsdPrice = (value) => {
  const number = safeNumber(value);
  if (number === null) return "—";
  if (Math.abs(number) < 1) return `$${number.toLocaleString("en-US", { maximumSignificantDigits: 6 })}`;
  return number.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
};

const formatCompactNumber = (value, currency = false) => {
  const number = safeNumber(value);
  if (number === null) return "—";
  const formatted = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(number);
  return currency ? `$${formatted}` : formatted;
};

const formatPercent = (value) => {
  const number = safeNumber(value);
  if (number === null) return "—";
  const sign = number > 0 ? "+" : number < 0 ? "−" : "";
  return `${sign}${Math.abs(number).toFixed(2)}%`;
};

const setStat = (name, value, tone = "") => {
  const element = marketStats[name];
  element.textContent = value;
  element.classList.remove("positive", "negative");
  if (tone) element.classList.add(tone);
};

const normalizeAddress = (address) => typeof address === "string" ? address.toLowerCase() : "";

const getBuckSide = (pair) => {
  const tokenAddress = normalizeAddress(CONFIG.buckTokenAddress);
  if (normalizeAddress(pair?.baseToken?.address) === tokenAddress) return "base";
  if (normalizeAddress(pair?.quoteToken?.address) === tokenAddress) return "quote";
  return null;
};

const getBuckLivePriceUsd = (pair) => {
  const buckSide = getBuckSide(pair);
  const basePriceUsd = safeNumber(pair?.priceUsd);
  if (buckSide === "base") return basePriceUsd;
  const basePriceInQuote = safeNumber(pair?.priceNative);
  if (buckSide === "quote" && basePriceUsd !== null && basePriceInQuote !== null && basePriceInQuote > 0) {
    return basePriceUsd / basePriceInQuote;
  }
  return null;
};

const parsePairStatistics = (pair) => {
  const buckSide = getBuckSide(pair);
  const marketCap = buckSide === "base" ? safeNumber(pair.marketCap) ?? safeNumber(pair.fdv) : null;
  const change = safeNumber(pair.priceChange?.h24);
  const buys = safeNumber(pair.txns?.h24?.buys);
  const sells = safeNumber(pair.txns?.h24?.sells);
  return {
    price: formatUsdPrice(getBuckLivePriceUsd(pair)),
    marketCap: formatCompactNumber(marketCap, true),
    liquidity: formatCompactNumber(pair.liquidity?.usd, true),
    volume: formatCompactNumber(pair.volume?.h24, true),
    change: formatPercent(change),
    changeTone: change === null ? "" : change >= 0 ? "positive" : "negative",
    buys: formatCompactNumber(buckSide === "quote" ? sells : buys),
    sells: formatCompactNumber(buckSide === "quote" ? buys : sells)
  };
};

const updateMarketPanel = (pair) => {
  const stats = parsePairStatistics(pair);
  const baseSymbol = pair.baseToken?.symbol || "—";
  const quoteSymbol = pair.quoteToken?.symbol || "—";
  const dexLabel = pair.labels?.[0] ? `${pair.dexId} ${pair.labels[0]}` : pair.dexId;

  marketSymbol.textContent = `${baseSymbol} / ${quoteSymbol}`;
  marketNetwork.textContent = `${pair.chainId} · ${dexLabel}`.toUpperCase();
  setStat("price", stats.price);
  setStat("market-cap", stats.marketCap);
  setStat("liquidity", stats.liquidity);
  setStat("volume", stats.volume);
  setStat("change", stats.change, stats.changeTone);
  setStat("buys", stats.buys);
  setStat("sells", stats.sells);
};

const isCanonicalBuckPair = (pair) => {
  if (!pair || typeof pair !== "object") return false;
  return pair.chainId?.toLowerCase() === CONFIG.chainSlug &&
    normalizeAddress(pair.pairAddress) === normalizeAddress(CONFIG.dexscreenerPairId) &&
    getBuckSide(pair) !== null;
};

const selectCanonicalPair = (pairs) => pairs.find(isCanonicalBuckPair) || null;

const showMarketLoading = () => {
  chartStateMessage.textContent = "LOADING BUCK MARKET...";
  chartRetry.hidden = true;
  chartWaiting.classList.remove("hidden", "is-error");
};

const showHistoryLoading = () => {
  chartStateMessage.textContent = "LOADING BUCK PRICE HISTORY...";
  chartRetry.hidden = true;
  chartWaiting.classList.remove("hidden", "is-error");
};

const showChartFailure = (message, statusText = "HISTORY TEMPORARILY UNAVAILABLE") => {
  chartStateMessage.textContent = message;
  chartRetry.hidden = false;
  chartWaiting.classList.remove("hidden");
  chartWaiting.classList.add("is-error");
  chartStatus.textContent = statusText;
  chartStatus.classList.add("error");
};

/* ---------- Truthful GeckoTerminal OHLCV line chart ---------- */
const SVG_NS = "http://www.w3.org/2000/svg";

const createSvgElement = (name, attributes = {}) => {
  const element = document.createElementNS(SVG_NS, name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
};

const formatChartPrice = formatUsdPrice;

const formatChartTime = (timestamp, duration) => new Date(timestamp).toLocaleString("en-US", duration > 86400000
  ? { day: "numeric", month: "short" }
  : { hour: "2-digit", minute: "2-digit" });

const parseOhlcvResponse = (payload) => {
  const candles = payload?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(candles)) throw new Error("GeckoTerminal returned malformed OHLCV data");
  return candles;
};

const normalizePricePoints = (candles) => {
  const uniquePoints = new Map();
  candles.forEach((candle) => {
    if (!Array.isArray(candle) || candle.length < 6) return;
    const timestamp = safeNumber(candle[0]);
    const close = safeNumber(candle[4]);
    const volume = safeNumber(candle[5]);
    if (timestamp === null || close === null || timestamp <= 0 || close <= 0) return;
    uniquePoints.set(timestamp, { timestamp: timestamp * 1000, price: close, volume });
  });
  return [...uniquePoints.values()].sort((left, right) => left.timestamp - right.timestamp);
};

const calculateChartDomain = (points) => {
  const prices = points.map((point) => point.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const realRange = maxPrice - minPrice;
  const padding = realRange > 0 ? realRange * .08 : Math.max(minPrice * .02, 1e-12);
  const paddedMinimum = Math.max(minPrice - padding, minPrice * .1);
  return { minPrice: paddedMinimum, maxPrice: maxPrice + padding, minValue: minPrice, maxValue: maxPrice };
};

const buildLinePath = (points) => points.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ");

const buildAreaPath = (points, baseline) => {
  if (!points.length) return "";
  return `${buildLinePath(points)} L${points.at(-1).x.toFixed(2)},${baseline.toFixed(2)} L${points[0].x.toFixed(2)},${baseline.toFixed(2)} Z`;
};

const renderChartGrid = ({ width, viewportWidth, height, padding, domain }) => {
  const gridElements = [];
  const axisElements = [];
  const lineCount = viewportWidth < 520 ? 4 : 5;
  for (let index = 0; index < lineCount; index += 1) {
    const ratio = index / (lineCount - 1);
    const y = padding.top + ratio * (height - padding.top - padding.bottom);
    const price = domain.maxPrice - ratio * (domain.maxPrice - domain.minPrice);
    gridElements.push(createSvgElement("line", { x1: padding.left, x2: width - padding.right, y1: y, y2: y }));
    const label = createSvgElement("text", { x: viewportWidth - 8, y: y + 4, "text-anchor": "end" });
    label.textContent = formatChartPrice(price);
    axisElements.push(label);
  }
  chartGrid.replaceChildren(...gridElements);
  return axisElements;
};

const renderChartAxes = ({ points, width, height, padding, duration, axisElements }) => {
  const labelCount = Math.max(4, Math.floor((width - padding.left - padding.right) / 180) + 1);
  const usedIndexes = new Set();
  const timeLabels = [];
  for (let index = 0; index < labelCount; index += 1) {
    const pointIndex = Math.round(index * (points.length - 1) / (labelCount - 1));
    if (usedIndexes.has(pointIndex)) continue;
    usedIndexes.add(pointIndex);
    const point = points[pointIndex];
    const label = createSvgElement("text", { x: point.x, y: height - 13, "text-anchor": index === 0 ? "start" : index === labelCount - 1 ? "end" : "middle" });
    label.textContent = formatChartTime(point.timestamp, duration);
    timeLabels.push(label);
  }
  chartYAxis = createSvgElement("g", { class: "chart-y-axis" });
  chartYAxis.replaceChildren(...axisElements);
  const chartXAxis = createSvgElement("g", { class: "chart-x-axis" });
  chartXAxis.replaceChildren(...timeLabels);
  chartAxisLabels.replaceChildren(chartYAxis, chartXAxis);
};

const updateStickyYAxis = () => {
  if (!chartYAxis) return;
  chartYAxis.setAttribute("transform", `translate(${Math.round(lineChart.scrollLeft)} 0)`);
};

const schedulePanUpdate = () => {
  if (chartPanFrame !== null) return;
  chartPanFrame = window.requestAnimationFrame(() => {
    chartPanFrame = null;
    updateStickyYAxis();
  });
};

const renderLineChart = (points) => {
  if (points.length < 2) return;
  const rect = lineChart.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  const viewportWidth = Math.round(rect.width);
  const width = Math.max(viewportWidth, Math.round((points.length - 1) * 6 + 114));
  const height = Math.round(rect.height);
  const padding = viewportWidth < 520
    ? { left: 12, right: 58, top: 22, bottom: 34 }
    : { left: 26, right: 88, top: 28, bottom: 40 };
  const domain = calculateChartDomain(points);
  const firstTime = points[0].timestamp;
  const lastTime = points.at(-1).timestamp;
  const duration = Math.max(lastTime - firstTime, 1);
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  renderedChartPoints = points.map((point) => ({
    ...point,
    x: padding.left + (point.timestamp - firstTime) / duration * plotWidth,
    y: padding.top + (domain.maxPrice - point.price) / (domain.maxPrice - domain.minPrice) * plotHeight
  }));

  chartSvg.style.setProperty("--chart-content-width", `${width}px`);
  chartSvg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  chartHitArea.setAttribute("x", "0");
  chartHitArea.setAttribute("y", "0");
  chartHitArea.setAttribute("width", String(width));
  chartHitArea.setAttribute("height", String(height));
  chartLine.setAttribute("d", buildLinePath(renderedChartPoints));
  chartArea.setAttribute("d", buildAreaPath(renderedChartPoints, height - padding.bottom));

  const axisElements = renderChartGrid({ width, viewportWidth, height, padding, domain });
  renderChartAxes({ points: renderedChartPoints, width, height, padding, duration, axisElements });

  const latest = renderedChartPoints.at(-1);
  const latestDot = createSvgElement("circle", { cx: latest.x, cy: latest.y, r: 3.2 });
  const latestLabel = createSvgElement("text", { x: width - 8, y: latest.y, "text-anchor": "end", "dominant-baseline": "middle" });
  latestLabel.textContent = formatChartPrice(latest.price);
  chartCurrentPrice.replaceChildren(latestDot, latestLabel);

  chartAccessibleSummary.textContent = `BUCK USD price from ${new Date(firstTime).toLocaleString()} to ${new Date(lastTime).toLocaleString()}. Starting price ${formatChartPrice(points[0].price)}. Latest price ${formatChartPrice(points.at(-1).price)}. Highest price ${formatChartPrice(domain.maxValue)}. Lowest price ${formatChartPrice(domain.minValue)}.`;

  if (pinChartToLatest) {
    lineChart.scrollLeft = lineChart.scrollWidth - lineChart.clientWidth;
    pinChartToLatest = false;
  }
  updateStickyYAxis();
};

const scheduleChartRender = () => {
  if (chartRenderFrame !== null) window.cancelAnimationFrame(chartRenderFrame);
  chartRenderFrame = window.requestAnimationFrame(() => {
    chartRenderFrame = null;
    renderLineChart(chartPoints);
  });
};

const findNearestPoint = (pointerX) => renderedChartPoints.reduce((nearest, point) =>
  !nearest || Math.abs(point.x - pointerX) < Math.abs(nearest.x - pointerX) ? point : nearest, null);

const showPointTooltip = (event) => {
  if (!renderedChartPoints.length || isChartDragging) return;
  const rect = lineChart.getBoundingClientRect();
  const point = findNearestPoint(event.clientX - rect.left + lineChart.scrollLeft);
  if (!point) return;

  const crosshairLine = createSvgElement("line", { x1: point.x, x2: point.x, y1: 28, y2: rect.height - 40 });
  const marker = createSvgElement("circle", { cx: point.x, cy: point.y, r: 4 });
  chartCrosshair.replaceChildren(crosshairLine, marker);
  chartCrosshair.hidden = false;

  const price = document.createElement("strong");
  price.textContent = formatChartPrice(point.price);
  const date = document.createElement("span");
  date.textContent = new Date(point.timestamp).toLocaleString();
  const volume = document.createElement("span");
  volume.textContent = point.volume === null ? "" : ` · Vol ${formatCompactNumber(point.volume, true)}`;
  chartTooltip.replaceChildren(price, date, volume);
  chartTooltip.hidden = false;
  const tooltipWidth = chartTooltip.offsetWidth;
  const visibleLeft = lineChart.scrollLeft;
  const visibleRight = visibleLeft + lineChart.clientWidth;
  const left = Math.min(Math.max(point.x + 12, visibleLeft + 8), visibleRight - tooltipWidth - 8);
  const top = Math.min(Math.max(point.y - 54, 8), rect.height - chartTooltip.offsetHeight - 8);
  chartTooltip.style.left = `${left}px`;
  chartTooltip.style.top = `${top}px`;
};

const handleChartPointerDown = (event) => {
  if (event.pointerType === "mouse") {
    chartDragStartX = event.clientX;
    chartDragStartScroll = lineChart.scrollLeft;
    isChartDragging = false;
    chartHitArea.setPointerCapture?.(event.pointerId);
  }
  showPointTooltip(event);
};

const handleChartPointerMove = (event) => {
  if (event.pointerType === "mouse" && (event.buttons & 1)) {
    const delta = event.clientX - chartDragStartX;
    if (Math.abs(delta) > 3) isChartDragging = true;
    if (isChartDragging) {
      lineChart.scrollLeft = chartDragStartScroll - delta;
      chartCrosshair.hidden = true;
      chartTooltip.hidden = true;
      schedulePanUpdate();
      event.preventDefault();
      return;
    }
  }
  if (event.pointerType !== "touch") showPointTooltip(event);
};

const handleChartPointerUp = (event) => {
  chartHitArea.releasePointerCapture?.(event.pointerId);
  window.requestAnimationFrame(() => { isChartDragging = false; });
};

const hidePointTooltip = (event) => {
  if (event.pointerType && event.pointerType !== "mouse") return;
  chartCrosshair.hidden = true;
  chartTooltip.hidden = true;
};

class HistoricalMarketNotSupportedError extends Error {
  constructor(message) {
    super(message);
    this.name = "HistoricalMarketNotSupportedError";
  }
}

const getPairCounterTokenAddress = (pair) => {
  const buckSide = getBuckSide(pair);
  if (buckSide === "base") return normalizeAddress(pair?.quoteToken?.address);
  if (buckSide === "quote") return normalizeAddress(pair?.baseToken?.address);
  return "";
};

const getProviderTokenAddress = (relationshipId) => {
  if (typeof relationshipId !== "string") return "";
  return normalizeAddress(relationshipId.split("_").at(-1));
};

const isProviderPoolIdentifier = (address) => /^0x(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(address);

const resetHistoricalPoolDiscovery = () => {
  historicalPoolAddress = null;
  historicalPoolBuckSide = null;
  historicalCounterTokenAddress = null;
};

const discoverHistoricalPool = async (pair, { force = false, signal } = {}) => {
  const liveCounterTokenAddress = getPairCounterTokenAddress(pair);
  if (!liveCounterTokenAddress) {
    throw new HistoricalMarketNotSupportedError("The live BUCK counter token could not be resolved");
  }

  if (force) resetHistoricalPoolDiscovery();
  if (historicalPoolAddress && historicalPoolBuckSide && historicalCounterTokenAddress === liveCounterTokenAddress) {
    return { address: historicalPoolAddress, buckTokenSide: historicalPoolBuckSide };
  }

  const response = await fetch(GECKO_TOKEN_POOLS_URL, { headers: { Accept: "application/json" }, signal });
  if (!response.ok) throw new Error(`GeckoTerminal pool discovery returned ${response.status}`);
  const payload = await response.json();
  const pools = Array.isArray(payload?.data) ? payload.data : [];
  const buckTokenAddress = normalizeAddress(CONFIG.buckTokenAddress);
  const candidates = pools.map((pool) => {
    const baseAddress = getProviderTokenAddress(pool?.relationships?.base_token?.data?.id);
    const quoteAddress = getProviderTokenAddress(pool?.relationships?.quote_token?.data?.id);
    const buckTokenSide = baseAddress === buckTokenAddress ? "base" : quoteAddress === buckTokenAddress ? "quote" : null;
    const counterTokenAddress = buckTokenSide === "base" ? quoteAddress : buckTokenSide === "quote" ? baseAddress : "";
    return {
      address: normalizeAddress(pool?.attributes?.address),
      buckTokenSide,
      counterTokenAddress,
      reserveUsd: safeNumber(pool?.attributes?.reserve_in_usd) ?? 0
    };
  }).filter((pool) =>
    pool.buckTokenSide &&
    pool.counterTokenAddress === liveCounterTokenAddress &&
    isProviderPoolIdentifier(pool.address)
  );

  candidates.sort((left, right) => {
    const leftIsCanonical = left.address === normalizeAddress(CONFIG.dexscreenerPairId);
    const rightIsCanonical = right.address === normalizeAddress(CONFIG.dexscreenerPairId);
    if (leftIsCanonical !== rightIsCanonical) return rightIsCanonical - leftIsCanonical;
    return right.reserveUsd - left.reserveUsd;
  });

  const selectedPool = candidates[0];
  if (!selectedPool) {
    throw new HistoricalMarketNotSupportedError("GeckoTerminal has no exact BUCK/GME pool");
  }

  historicalPoolAddress = selectedPool.address;
  historicalPoolBuckSide = selectedPool.buckTokenSide;
  historicalCounterTokenAddress = selectedPool.counterTokenAddress;
  return { address: historicalPoolAddress, buckTokenSide: historicalPoolBuckSide };
};

const buildOhlcvUrl = (poolAddress, buckTokenSide, beforeTimestamp = null) => {
  const endpoint = new URL(`https://api.geckoterminal.com/api/v2/networks/${CONFIG.geckoNetworkId}/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute`);
  endpoint.searchParams.set("aggregate", String(CONFIG.historyAggregate));
  endpoint.searchParams.set("limit", String(CONFIG.historyLimit));
  endpoint.searchParams.set("currency", "usd");
  endpoint.searchParams.set("token", buckTokenSide);
  if (beforeTimestamp !== null) endpoint.searchParams.set("before_timestamp", String(beforeTimestamp));
  return endpoint.toString();
};

const fetchPoolOhlcv = async ({ poolAddress, buckTokenSide, signal }) => {
  const candles = [];
  let beforeTimestamp = null;
  let previousEarliest = null;
  let pageCount = 0;

  while (pageCount < 25) {
    const response = await fetch(buildOhlcvUrl(poolAddress, buckTokenSide, beforeTimestamp), { headers: { Accept: "application/json" }, signal });
    if (response.status === 404 || response.status === 422) {
      throw new HistoricalMarketNotSupportedError(`GeckoTerminal OHLCV does not support this pool (${response.status})`);
    }
    if (!response.ok) throw new Error(`GeckoTerminal OHLCV returned ${response.status}`);
    const pageCandles = parseOhlcvResponse(await response.json());
    pageCount += 1;
    candles.push(...pageCandles);
    if (pageCandles.length < CONFIG.historyLimit) break;

    const timestamps = pageCandles.map((candle) => safeNumber(candle?.[0])).filter((timestamp) => timestamp !== null);
    const earliest = timestamps.length ? Math.min(...timestamps) : null;
    if (earliest === null || (previousEarliest !== null && earliest >= previousEarliest)) break;
    previousEarliest = earliest;
    beforeTimestamp = earliest;
  }

  if (pageCount === 25) throw new Error("GeckoTerminal OHLCV pagination safety limit reached");
  return { candles, pageCount };
};

const buildHistoryCandidate = (history, tokenSide, livePrice) => {
  const points = normalizePricePoints(history.candles);
  const latestClose = points.at(-1)?.price ?? null;
  const relativeDifference = points.length >= 2 && latestClose !== null && livePrice !== null
    ? Math.abs(latestClose - livePrice) / Math.max(livePrice, Number.EPSILON)
    : Number.POSITIVE_INFINITY;
  return { points, pageCount: history.pageCount, tokenSide, latestClose, relativeDifference };
};

const loadHistoricalChart = async (pair, { force = false } = {}) => {
  historyRequestedDexscreenerPairId = pair.pairAddress;
  historyRequestController?.abort();
  historyRequestController = new AbortController();
  showHistoryLoading();

  try {
    const providerPool = await discoverHistoricalPool(pair, { force, signal: historyRequestController.signal });
    if (normalizeAddress(selectedPair?.pairAddress) !== normalizeAddress(pair.pairAddress)) return;
    const livePrice = getBuckLivePriceUsd(pair);
    if (livePrice === null || livePrice <= 0) throw new Error("Dexscreener returned no valid BUCK USD price");
    const cachePrefix = `${CONFIG.geckoNetworkId}:${providerPool.address}:${CONFIG.historyAggregate}m`;
    if (!force) {
      const cachedHistory = [...historyCache.entries()].find(([key]) => key.startsWith(`${cachePrefix}:`))?.[1];
      if (cachedHistory) {
        chartPoints = cachedHistory.points;
        pinChartToLatest = true;
        chartWaiting.classList.add("hidden");
        chartStatus.classList.remove("error");
        chartStatus.textContent = "LIVE CHART READY";
        scheduleChartRender();
        return;
      }
    }

    const primaryHistory = await fetchPoolOhlcv({
      poolAddress: providerPool.address,
      buckTokenSide: providerPool.buckTokenSide,
      signal: historyRequestController.signal
    });
    if (normalizeAddress(selectedPair?.pairAddress) !== normalizeAddress(pair.pairAddress)) return;
    const candidates = [buildHistoryCandidate(primaryHistory, providerPool.buckTokenSide, livePrice)];
    const primaryCandidate = candidates[0];
    if (primaryCandidate.points.length < 2 || primaryCandidate.relativeDifference > CONFIG.orientationTolerance) {
      const fallbackTokenSide = providerPool.buckTokenSide === "base" ? "quote" : "base";
      const fallbackHistory = await fetchPoolOhlcv({
        poolAddress: providerPool.address,
        buckTokenSide: fallbackTokenSide,
        signal: historyRequestController.signal
      });
      candidates.push(buildHistoryCandidate(fallbackHistory, fallbackTokenSide, livePrice));
    }

    const validCandidates = candidates
      .filter((candidate) => candidate.points.length >= 2 && candidate.latestClose > 0)
      .sort((left, right) => left.relativeDifference - right.relativeDifference);
    if (!validCandidates.length) {
      showChartFailure("NOT ENOUGH BUCK MARKET HISTORY YET");
      return;
    }
    const selectedHistory = validCandidates[0];
    if (selectedHistory.relativeDifference > CONFIG.orientationTolerance) {
      showChartFailure("REAL BUCK PRICE HISTORY TEMPORARILY UNAVAILABLE");
      return;
    }

    const cacheKey = `${cachePrefix}:${selectedHistory.tokenSide}`;
    historyCache.set(cacheKey, selectedHistory);
    chartPoints = selectedHistory.points;
    pinChartToLatest = true;
    chartWaiting.classList.add("hidden");
    chartStatus.classList.remove("error");
    chartStatus.textContent = "LIVE CHART READY";
    scheduleChartRender();
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Unable to load verified BUCK pool history.", error);
    if (error.name === "HistoricalMarketNotSupportedError") {
      showChartFailure("BUCK/GME HISTORICAL DATA IS NOT YET SUPPORTED", "MARKET HISTORY NOT SUPPORTED");
    } else {
      showChartFailure("REAL BUCK PRICE HISTORY TEMPORARILY UNAVAILABLE");
    }
  }
};

const fetchCanonicalPair = async () => {
  marketRequestController?.abort();
  marketRequestController = new AbortController();
  const response = await fetch(DEX_API_URL, {
    headers: { Accept: "application/json" },
    signal: marketRequestController.signal
  });
  if (!response.ok) throw new Error(`Dexscreener API returned ${response.status}`);
  const data = await response.json();
  const pairs = Array.isArray(data?.pairs) ? data.pairs : [];
  const pair = selectCanonicalPair(pairs);
  if (!pair) throw new Error("Dexscreener canonical pair response failed Buck address validation");
  return pair;
};

const resolveBuckMarket = async ({ initial = false } = {}) => {
  if ((document.hidden && !initial) || isMarketRequestInFlight) return;
  isMarketRequestInFlight = true;
  if (initial) showMarketLoading();

  try {
    const pair = await fetchCanonicalPair();

    updateMarketPanel(pair);
    const pairChanged = normalizeAddress(selectedPair?.pairAddress) !== normalizeAddress(pair.pairAddress);
    selectedPair = pair;
    if (pairChanged || normalizeAddress(historyRequestedDexscreenerPairId) !== normalizeAddress(pair.pairAddress)) {
      await loadHistoricalChart(pair);
    }

    if (marketRefreshInterval === null) {
      marketRefreshInterval = window.setInterval(() => resolveBuckMarket(), CONFIG.refreshMs);
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Unable to resolve the canonical BUCK market.", error);
    if (!selectedPair) showChartFailure("BUCK MARKET TEMPORARILY UNAVAILABLE");
  } finally {
    isMarketRequestInFlight = false;
  }
};

const initializeBuckMarket = () => {
  chartRetry.addEventListener("click", () => selectedPair
    ? loadHistoricalChart(selectedPair, { force: true })
    : resolveBuckMarket({ initial: true }));
  chartHitArea.addEventListener("pointerdown", handleChartPointerDown);
  chartHitArea.addEventListener("pointermove", handleChartPointerMove);
  chartHitArea.addEventListener("pointerup", handleChartPointerUp);
  chartHitArea.addEventListener("pointercancel", handleChartPointerUp);
  chartHitArea.addEventListener("pointerleave", hidePointTooltip);
  lineChart.addEventListener("scroll", schedulePanUpdate, { passive: true });
  lineChart.addEventListener("wheel", (event) => {
    if (!event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    lineChart.scrollLeft += event.deltaY;
    schedulePanUpdate();
  }, { passive: false });
  new ResizeObserver(() => {
    const maximumScroll = lineChart.scrollWidth - lineChart.clientWidth;
    if (maximumScroll - lineChart.scrollLeft < 4) pinChartToLatest = true;
    scheduleChartRender();
  }).observe(lineChart);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resolveBuckMarket({ initial: !selectedPair });
  });
  window.addEventListener("pagehide", () => {
    marketRequestController?.abort();
    historyRequestController?.abort();
    if (chartRenderFrame !== null) window.cancelAnimationFrame(chartRenderFrame);
    if (chartPanFrame !== null) window.cancelAnimationFrame(chartPanFrame);
    if (marketRefreshInterval !== null) window.clearInterval(marketRefreshInterval);
  }, { once: true });
  resolveBuckMarket({ initial: true });
};

window.addEventListener("DOMContentLoaded", initializeBuckMarket, { once: true });

/* ---------- Seamless hero ticker ---------- */
const HERO_TICKER_ITEMS = Object.freeze([
  "BUCK IS BACK",
  "GAMESTOP",
  "POWER TO THE PLAYERS",
  "LEVEL UP",
  "BUCK THE BUNNY",
  "PLAYER ONE READY",
  "GAME ON",
  "BUCK IS BACK"
]);

const heroTicker = document.querySelector(".marquee");
let heroTickerResizeFrame = null;

const createHeroTickerSequence = (isDuplicate = false) => {
  const sequence = document.createElement("div");
  sequence.className = "marquee-group";
  if (isDuplicate) sequence.setAttribute("aria-hidden", "true");
  HERO_TICKER_ITEMS.forEach((item) => {
    const label = document.createElement("span");
    const separator = document.createElement("i");
    label.textContent = item;
    separator.textContent = "•";
    separator.setAttribute("aria-hidden", "true");
    sequence.append(label, separator);
  });
  return sequence;
};

const measureHeroTicker = () => {
  heroTickerResizeFrame = null;
  const track = heroTicker.querySelector(".marquee-track");
  const sequence = heroTicker.querySelector(".marquee-group");
  const sequenceWidth = sequence.getBoundingClientRect().width;
  const requiredCopies = Math.ceil(heroTicker.clientWidth / sequenceWidth) + 2;
  track.querySelectorAll('.marquee-group[aria-hidden="true"]').forEach((duplicate) => duplicate.remove());
  const duplicateFragment = document.createDocumentFragment();
  for (let index = 1; index < requiredCopies; index += 1) {
    duplicateFragment.appendChild(createHeroTickerSequence(true));
  }
  track.appendChild(duplicateFragment);
  heroTicker.style.setProperty("--ticker-distance", `${sequenceWidth}px`);
  heroTicker.dataset.copyCount = String(requiredCopies);
  heroTicker.classList.add("is-ready");
};

const scheduleHeroTickerMeasurement = () => {
  if (heroTickerResizeFrame !== null) return;
  heroTickerResizeFrame = window.requestAnimationFrame(measureHeroTicker);
};

const initializeHeroTicker = () => {
  const track = document.createElement("div");
  track.className = "marquee-track";
  track.append(createHeroTickerSequence(), createHeroTickerSequence(true));
  heroTicker.replaceChildren(track);
  scheduleHeroTickerMeasurement();
  document.fonts?.ready.then(scheduleHeroTickerMeasurement);
  const tickerResizeObserver = new ResizeObserver(scheduleHeroTickerMeasurement);
  tickerResizeObserver.observe(heroTicker);
  window.addEventListener("pagehide", () => {
    tickerResizeObserver.disconnect();
    if (heroTickerResizeFrame !== null) window.cancelAnimationFrame(heroTickerResizeFrame);
  }, { once: true });
};

initializeHeroTicker();

/* ---------- Four-row seamless artwork marquee ---------- */
const GALLERY_ROWS = Object.freeze([
  Object.freeze(["assets/pict1.png", "assets/pict2.png", "assets/pict3.png", "assets/pict4.png", "assets/pict5.png", "assets/pict6.JPG", "assets/pict7.png"]),
  Object.freeze(["assets/pict8.png", "assets/pict9.JPG", "assets/pict10.png", "assets/pict11.JPG", "assets/pict12.JPG", "assets/pict13.png", "assets/pict14.png"]),
  Object.freeze(["assets/pict15.JPG", "assets/pict16.png", "assets/pict17.JPG", "assets/pict18.JPG", "assets/pict19.png", "assets/pict20.png"]),
  Object.freeze(["assets/pict21.png", "assets/pict22.png", "assets/pict23.png", "assets/pict24.JPG", "assets/pict25.png", "assets/pict26.JPG"])
]);
const GALLERY_ROW_STARTS = Object.freeze([1, 8, 15, 21]);

const GALLERY_DIMENSIONS = Object.freeze([
  [1586, 992], [1295, 1214], [1303, 1207], [1254, 1254], [1677, 938], [1536, 1536], [1254, 1254],
  [1254, 1254], [1536, 1536], [1448, 1086], [1536, 1536], [1536, 1536], [1254, 1254], [1470, 1070],
  [1536, 1536], [1085, 1450], [1536, 1536], [1536, 1536], [1254, 1254], [1448, 1086], [1254, 1254],
  [1284, 1225], [1254, 1254], [1536, 1536], [1402, 1122], [1536, 1536]
]);

const galleryMarquee = document.querySelector(".gallery-marquee");
let galleryResizeFrame = null;

const createGalleryImage = (asset, artworkNumber, isDuplicate, rowIndex) => {
  const tile = document.createElement("div");
  const image = document.createElement("img");
  tile.className = "gallery-tile";
  image.src = asset;
  image.alt = isDuplicate ? "" : `Buck artwork ${artworkNumber}`;
  [image.width, image.height] = GALLERY_DIMENSIONS[artworkNumber - 1];
  image.loading = rowIndex === 0 && artworkNumber <= 6 ? "eager" : "lazy";
  image.decoding = "async";
  image.addEventListener("load", scheduleGalleryMeasurement, { once: true });
  image.addEventListener("error", () => {
    const row = tile.closest(".gallery-row");
    const failedSource = image.getAttribute("src");
    row?.querySelectorAll(".gallery-tile").forEach((candidate) => {
      if (candidate.querySelector("img")?.getAttribute("src") === failedSource) candidate.classList.add("is-broken");
    });
    scheduleGalleryMeasurement();
  }, { once: true });
  tile.appendChild(image);
  return tile;
};

const createGallerySequence = (rowAssets, rowStartIndex, isDuplicate, rowIndex) => {
  const sequence = document.createElement("div");
  sequence.className = "gallery-sequence";
  if (isDuplicate) sequence.setAttribute("aria-hidden", "true");
  rowAssets.forEach((asset, index) => sequence.appendChild(
    createGalleryImage(asset, rowStartIndex + index, isDuplicate, rowIndex)
  ));
  return sequence;
};

const createGalleryRow = (rowAssets, rowIndex) => {
  const row = document.createElement("div");
  const track = document.createElement("div");
  const rowStartIndex = GALLERY_ROW_STARTS[rowIndex];
  row.className = `gallery-row gallery-row--${rowIndex % 2 === 0 ? "right" : "left"}`;
  row.dataset.rowIndex = String(rowIndex);
  track.className = "gallery-track";
  track.append(
    createGallerySequence(rowAssets, rowStartIndex, false, rowIndex),
    createGallerySequence(rowAssets, rowStartIndex, true, rowIndex)
  );
  row.appendChild(track);
  return row;
};

const measureGalleryRows = () => {
  galleryResizeFrame = null;
  galleryMarquee.querySelectorAll(".gallery-row").forEach((row) => {
    const sequence = row.querySelector(".gallery-sequence");
    const track = row.querySelector(".gallery-track");
    const trackGap = Number.parseFloat(getComputedStyle(track).columnGap) || 0;
    const sequenceDistance = sequence.getBoundingClientRect().width + trackGap;
    const needsUltrawideCopy = galleryMarquee.clientWidth > sequenceDistance;
    const ultrawideCopy = track.querySelector(".gallery-sequence--ultrawide");
    if (needsUltrawideCopy && !ultrawideCopy) {
      const rowIndex = Number(row.dataset.rowIndex);
      const extraSequence = createGallerySequence(GALLERY_ROWS[rowIndex], GALLERY_ROW_STARTS[rowIndex], true, rowIndex);
      extraSequence.classList.add("gallery-sequence--ultrawide");
      track.appendChild(extraSequence);
    } else if (!needsUltrawideCopy && ultrawideCopy) {
      ultrawideCopy.remove();
    }
    row.style.setProperty("--gallery-distance", `${sequenceDistance}px`);
    row.classList.add("is-ready");
  });
};

const scheduleGalleryMeasurement = () => {
  if (galleryResizeFrame !== null) return;
  galleryResizeFrame = window.requestAnimationFrame(measureGalleryRows);
};

const initializeGalleryMarquee = () => {
  const fragment = document.createDocumentFragment();
  GALLERY_ROWS.forEach((rowAssets, rowIndex) => fragment.appendChild(createGalleryRow(rowAssets, rowIndex)));
  galleryMarquee.replaceChildren(fragment);
  scheduleGalleryMeasurement();
  const galleryResizeObserver = new ResizeObserver(scheduleGalleryMeasurement);
  galleryResizeObserver.observe(galleryMarquee);
  window.addEventListener("pagehide", () => {
    galleryResizeObserver.disconnect();
    if (galleryResizeFrame !== null) window.cancelAnimationFrame(galleryResizeFrame);
  }, { once: true });
};

initializeGalleryMarquee();
