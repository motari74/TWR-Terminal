# TWR Terminal

TWR Terminal is a local Windows-friendly trading dashboard for Trade with Ricardo. It scans a ticker,
shows TWR Edge Calculator profile levels, and runs an allocation model.

## Data Coverage

- Yahoo Finance regular, pre-market, and after-hours data is enabled as a no-key fallback.
- Alpaca market data is used first when API credentials are configured.
- Finnhub can be added as an extra free-token quote source.
- Alpaca's overnight feeds cover the 8:00 PM-4:00 AM ET overnight stock session on supported U.S. securities.
- TWR Terminal compares provider timestamps and displays the freshest valid quote it can access.

## Start on Windows

Double-click:

```text
start-windows.bat
```

Then open:

```text
http://127.0.0.1:3000
```

You can also start it from PowerShell:

```powershell
npm run windows
```

## Enable Overnight Data

Set these environment variables before starting the server:

```powershell
$env:ALPACA_API_KEY="your_key_here"
$env:ALPACA_API_SECRET="your_secret_here"
$env:ALPACA_MARKET_FEED="iex"
$env:ALPACA_OVERNIGHT_FEED="overnight"
$env:FINNHUB_API_KEY="optional_finnhub_key"
npm run windows
```

Use `iex` for Alpaca's no-cost regular market feed, or `sip` if your Alpaca plan includes SIP.
Use `overnight` for Alpaca's free overnight feed where available. Use `boats` if your Alpaca plan
supports BOATS data and you want that feed. Without these keys, the app cannot see a true 11:25 PM
stock price and will show the freshest Yahoo quote instead.

TradingView is not used as a raw quote source because its public developer tools are for charts,
broker integrations, and alerts, not a standard latest-price market-data API. Robinhood, Finviz,
Koyfin, Investing.com, Polygon, Twelve Data, Unusual Whales, and Webull are not included in this
free-only build because they either require paid plans, broker approval, or do not provide a simple
free overnight stock-price API for this use case.

## What It Includes

- TWR Terminal black, emerald, and gold brand styling.
- Live quote lookup with combined Yahoo and Alpaca support.
- Optional Alpaca and Finnhub free-token quote support.
- Overnight-aware stale quote warnings.
- Normal and risk profile buy/get-out levels.
- Built-in allocation model using trend, momentum, volatility, Sharpe, and drawdown.
