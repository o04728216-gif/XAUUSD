/**
 * Generates pre-configured, 100% Free Forever MQL5 & MQL4 Expert Advisors (AurumExnessBridge)
 * that connect any Exness MetaTrader 5 / MetaTrader 4 terminal directly to this platform
 * with ZERO third-party paid APIs (no mtapi.online, no MetaApi, no trials ever).
 */

function escapeMqlString(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '');
}

export function generateMt5BridgeEa(params: {
  serverUrl: string;
  bridgeKey: string;
  defaultSymbol: string;
}): string {
  const safeUrl = escapeMqlString(params.serverUrl.replace(/\/+$/, ''));
  const safeKey = escapeMqlString(params.bridgeKey);
  const safeSym = escapeMqlString(params.defaultSymbol || 'XAUUSDm');

  return `//+------------------------------------------------------------------+
//|                                          AurumExnessBridge.mq5   |
//|         100% Free Forever Direct Exness MT5 Bridge (No Trials)   |
//+------------------------------------------------------------------+
#property copyright "Aurum Signals — Free Forever Exness Bridge"
#property version   "1.00"
#property strict

#include <Trade\\Trade.mqh>

input string InpServerUrl     = "${safeUrl}";   // Your Aurum App URL
input string InpBridgeKey     = "${safeKey}";   // Your Private Bridge Key
input string InpGoldSymbol    = "${safeSym}";   // Gold Symbol (XAUUSDm / XAUUSD / XAUUSDc)
input int    InpPollSeconds   = 1;              // Poll interval in seconds (1 = instant)
input int    InpSlippagePts   = 50;             // Max slippage in points

CTrade g_trade;
string g_activeSymbol = "";
bool   g_connected    = false;
string g_lastStatus   = "Connecting...";

//+------------------------------------------------------------------+
//| Resolve best Gold symbol available on this Exness account        |
//+------------------------------------------------------------------+
string ResolveGoldSymbol()
{
   string candidates[6];
   candidates[0] = InpGoldSymbol;
   candidates[1] = _Symbol;
   candidates[2] = "XAUUSDm";
   candidates[3] = "XAUUSD";
   candidates[4] = "XAUUSDc";
   candidates[5] = "GOLDm";

   for(int i = 0; i < 6; i++)
   {
      string sym = candidates[i];
      if(StringLen(sym) < 3) continue;
      string upper = sym;
      StringToUpper(upper);
      if(StringFind(upper, "XAU") < 0 && StringFind(upper, "GOLD") < 0) continue;
      if(SymbolSelect(sym, true))
      {
         double bid = SymbolInfoDouble(sym, SYMBOL_BID);
         if(bid > 100.0) return sym;
      }
   }
   SymbolSelect(InpGoldSymbol, true);
   return InpGoldSymbol;
}

//+------------------------------------------------------------------+
//| JSON string escaping helper                                      |
//+------------------------------------------------------------------+
string JsonEsc(string s)
{
   StringReplace(s, "\\\\", "\\\\\\\\");
   StringReplace(s, "\\"", "\\\\\\"");
   StringReplace(s, "\\r", "");
   StringReplace(s, "\\n", " ");
   return s;
}

//+------------------------------------------------------------------+
//| Minimal zero-dependency JSON field extractors                    |
//+------------------------------------------------------------------+
string ExtractJsonString(const string json, const string key, int startPos = 0)
{
   string pattern = "\\"" + key + "\\":\\"";
   int pos = StringFind(json, pattern, startPos);
   if(pos < 0) return "";
   pos += StringLen(pattern);
   int endPos = pos;
   int len = StringLen(json);
   while(endPos < len)
   {
      ushort ch = StringGetCharacter(json, endPos);
      if(ch == '"' && (endPos == pos || StringGetCharacter(json, endPos - 1) != '\\\\'))
         break;
      endPos++;
   }
   return StringSubstr(json, pos, endPos - pos);
}

double ExtractJsonNumber(const string json, const string key, int startPos = 0, double fallback = 0.0)
{
   string pattern = "\\"" + key + "\\":";
   int pos = StringFind(json, pattern, startPos);
   if(pos < 0) return fallback;
   pos += StringLen(pattern);
   int len = StringLen(json);
   while(pos < len && (StringGetCharacter(json, pos) == ' ' || StringGetCharacter(json, pos) == '"'))
      pos++;
   int endPos = pos;
   while(endPos < len)
   {
      ushort ch = StringGetCharacter(json, endPos);
      if((ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '+')
         endPos++;
      else
         break;
   }
   if(endPos <= pos) return fallback;
   return StringToDouble(StringSubstr(json, pos, endPos - pos));
}

//+------------------------------------------------------------------+
//| Normalize lot size to broker volume step & min/max limits        |
//+------------------------------------------------------------------+
double NormalizeVolume(const string sym, double rawLots)
{
   double minVol  = SymbolInfoDouble(sym, SYMBOL_VOLUME_MIN);
   double maxVol  = SymbolInfoDouble(sym, SYMBOL_VOLUME_MAX);
   double stepVol = SymbolInfoDouble(sym, SYMBOL_VOLUME_STEP);
   if(minVol <= 0.0)  minVol  = 0.01;
   if(maxVol <= 0.0)  maxVol  = 100.0;
   if(stepVol <= 0.0) stepVol = 0.01;

   double clamped = MathMax(minVol, MathMin(maxVol, rawLots));
   double steps   = MathFloor((clamped + 1e-9) / stepVol);
   double out     = steps * stepVol;
   if(out < minVol) out = minVol;
   return NormalizeDouble(out, 2);
}

//+------------------------------------------------------------------+
//| Pick supported broker filling mode automatically                 |
//+------------------------------------------------------------------+
void ConfigureFillingMode(const string sym)
{
   long filling = SymbolInfoInteger(sym, SYMBOL_FILLING_MODE);
   if((filling & SYMBOL_FILLING_IOC) == SYMBOL_FILLING_IOC)
      g_trade.SetTypeFilling(ORDER_FILLING_IOC);
   else if((filling & SYMBOL_FILLING_FOK) == SYMBOL_FILLING_FOK)
      g_trade.SetTypeFilling(ORDER_FILLING_FOK);
   else
      g_trade.SetTypeFilling(ORDER_FILLING_RETURN);
}

//+------------------------------------------------------------------+
//| Count currently open Gold positions on this Exness account       |
//+------------------------------------------------------------------+
int CountOpenGoldPositions()
{
   int count = 0;
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      string u = sym;
      StringToUpper(u);
      if(StringFind(u, "XAU") >= 0 || StringFind(u, "GOLD") >= 0)
         count++;
   }
   return count;
}

//+------------------------------------------------------------------+
//| Send HTTP POST with Bridge Key header                            |
//+------------------------------------------------------------------+
bool PostBridgeJson(const string path, const string body, string &responseOut)
{
   string url = InpServerUrl + path;
   string headers = "Content-Type: application/json\\r\\nX-Bridge-Key: " + InpBridgeKey + "\\r\\n";
   uchar postData[];
   int bytes = StringToCharArray(body, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(bytes > 0) ArrayResize(postData, bytes - 1); // strip trailing null byte

   uchar result[];
   string resultHeaders;
   ResetLastError();
   int code = WebRequest("POST", url, headers, 6000, postData, result, resultHeaders);
   if(code == -1)
   {
      int err = GetLastError();
      if(err == 4014)
         g_lastStatus = "Enable WebRequest URL in Tools -> Options -> Expert Advisors: " + InpServerUrl;
      else
         g_lastStatus = "Network error #" + IntegerToString(err);
      return false;
   }
   responseOut = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code < 200 || code >= 300)
   {
      g_lastStatus = "HTTP " + IntegerToString(code) + ": " + StringSubstr(responseOut, 0, 80);
      return false;
   }
   return true;
}

//+------------------------------------------------------------------+
//| Report execution result back to Aurum Server immediately         |
//+------------------------------------------------------------------+
void SendAck(const string cmdId, bool ok, const string ticket, double fillPrice, double tp, double sl, const string msg, int closedCount = 0)
{
   string payload = "{";
   payload += "\\"commandId\\":\\"" + JsonEsc(cmdId) + "\\",";
   payload += "\\"ok\\":" + (ok ? "true" : "false") + ",";
   payload += "\\"ticket\\":\\"" + JsonEsc(ticket) + "\\",";
   payload += "\\"fillPrice\\":" + DoubleToString(fillPrice, 2) + ",";
   payload += "\\"tpPrice\\":" + DoubleToString(tp, 2) + ",";
   payload += "\\"slPrice\\":" + DoubleToString(sl, 2) + ",";
   payload += "\\"closedCount\\":" + IntegerToString(closedCount) + ",";
   payload += "\\"message\\":\\"" + JsonEsc(msg) + "\\"";
   payload += "}";

   string resp = "";
   PostBridgeJson("/api/ea/ack", payload, resp);
}

//+------------------------------------------------------------------+
//| Execute a single command from the server queue                   |
//+------------------------------------------------------------------+
void ProcessCommandBlock(const string cmdJson)
{
   string cmdId = ExtractJsonString(cmdJson, "commandId");
   string type  = ExtractJsonString(cmdJson, "type");
   if(StringLen(cmdId) == 0 || StringLen(type) == 0) return;

   if(type == "OPEN")
   {
      string sym       = ExtractJsonString(cmdJson, "symbol");
      string dir       = ExtractJsonString(cmdJson, "direction");
      double rawLots   = ExtractJsonNumber(cmdJson, "lots", 0, 0.01);
      double tpReq     = ExtractJsonNumber(cmdJson, "tpPrice", 0, 0.0);
      double slReq     = ExtractJsonNumber(cmdJson, "slPrice", 0, 0.0);
      double tpDist    = ExtractJsonNumber(cmdJson, "targetTpDist", 0, 0.0);
      double slDist    = ExtractJsonNumber(cmdJson, "targetSlDist", 0, 0.0);
      int maxOpen      = (int)ExtractJsonNumber(cmdJson, "maxOpenPositions", 0, 1);
      int isAuto       = (int)ExtractJsonNumber(cmdJson, "isAuto", 0, 1);
      long magic       = (long)ExtractJsonNumber(cmdJson, "magic", 0, 77088);
      string comment   = ExtractJsonString(cmdJson, "comment");

      if(StringLen(sym) < 3 || !SymbolSelect(sym, true))
         sym = g_activeSymbol;
      SymbolSelect(sym, true);

      if(isAuto == 1 && maxOpen > 0 && CountOpenGoldPositions() >= maxOpen)
      {
         SendAck(cmdId, false, "", 0, tpReq, slReq, "SKIPPED: Max open Gold trades (" + IntegerToString(maxOpen) + ") already active on Exness.");
         return;
      }

      MqlTick tick;
      if(!SymbolInfoTick(sym, tick) || tick.bid <= 100.0 || tick.ask <= 100.0)
      {
         SendAck(cmdId, false, "", 0, tpReq, slReq, "Could not read live quote for " + sym);
         return;
      }

      int digits = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      double lots = NormalizeVolume(sym, rawLots);
      double entryEst = (dir == "BUY") ? tick.ask : tick.bid;

      // Always preserve full strategy positive R:R anchored cleanly to real live Exness Bid/Ask
      double tp = tpReq;
      double sl = slReq;
      if(tpDist >= 0.5 && slDist >= 0.5)
      {
         tp = (dir == "BUY") ? (entryEst + tpDist) : (entryEst - tpDist);
         sl = (dir == "BUY") ? (entryEst - slDist) : (entryEst + slDist);
      }
      tp = NormalizeDouble(tp, digits);
      sl = NormalizeDouble(sl, digits);

      g_trade.SetExpertMagicNumber(magic);
      g_trade.SetDeviationInPoints(InpSlippagePts);
      ConfigureFillingMode(sym);

      bool sent = false;
      if(dir == "BUY")
         sent = g_trade.Buy(lots, sym, tick.ask, sl, tp, comment);
      else if(dir == "SELL")
         sent = g_trade.Sell(lots, sym, tick.bid, sl, tp, comment);

      uint retcode = g_trade.ResultRetcode();
      if(!sent || (retcode != TRADE_RETCODE_DONE && retcode != TRADE_RETCODE_PLACED))
      {
         string err = "Exness MT5 rejected order (code " + IntegerToString((int)retcode) + "): " + g_trade.ResultRetcodeDescription();
         SendAck(cmdId, false, "", entryEst, tp, sl, err);
         return;
      }

      ulong orderTicket = g_trade.ResultOrder();
      double fillPx = g_trade.ResultPrice();
      if(fillPx <= 100.0) fillPx = entryEst;

      // Post-fill slippage protection: re-anchor TP & SL to exact broker fill price if slipped >= $0.35
      if(tpDist >= 0.5 && slDist >= 0.5 && MathAbs(fillPx - entryEst) >= 0.35)
      {
         double adjTp = NormalizeDouble((dir == "BUY") ? (fillPx + tpDist) : (fillPx - tpDist), digits);
         double adjSl = NormalizeDouble((dir == "BUY") ? (fillPx - slDist) : (fillPx + slDist), digits);
         if(g_trade.PositionModify(sym, adjSl, adjTp))
         {
            tp = adjTp;
            sl = adjSl;
         }
      }

      SendAck(cmdId, true, (string)orderTicket, fillPx, tp, sl,
              "Filled directly on Exness MT5 @ $" + DoubleToString(fillPx, 2) + " · Ticket #" + (string)orderTicket);
      return;
   }

   if(type == "CLOSE")
   {
      string ticketStr = ExtractJsonString(cmdJson, "ticket");
      ulong ticket = (ulong)StringToInteger(ticketStr);
      if(ticket == 0 || !PositionSelectByTicket(ticket))
      {
         SendAck(cmdId, false, ticketStr, 0, 0, 0, "Position #" + ticketStr + " not found on Exness MT5.");
         return;
      }
      ConfigureFillingMode(PositionGetString(POSITION_SYMBOL));
      g_trade.SetDeviationInPoints(InpSlippagePts);
      bool closed = g_trade.PositionClose(ticket);
      if(!closed)
      {
         SendAck(cmdId, false, ticketStr, 0, 0, 0, "Failed to close #" + ticketStr + ": " + g_trade.ResultRetcodeDescription());
         return;
      }
      SendAck(cmdId, true, ticketStr, g_trade.ResultPrice(), 0, 0, "Closed Exness position #" + ticketStr, 1);
      return;
   }

   if(type == "CLOSE_ALL")
   {
      int closedCount = 0;
      for(int i = PositionsTotal() - 1; i >= 0; i--)
      {
         ulong ticket = PositionGetTicket(i);
         if(ticket == 0) continue;
         string sym = PositionGetString(POSITION_SYMBOL);
         string u = sym;
         StringToUpper(u);
         if(StringFind(u, "XAU") < 0 && StringFind(u, "GOLD") < 0) continue;
         ConfigureFillingMode(sym);
         g_trade.SetDeviationInPoints(InpSlippagePts);
         if(g_trade.PositionClose(ticket))
            closedCount++;
      }
      SendAck(cmdId, true, "", 0, 0, 0, "Closed " + IntegerToString(closedCount) + " open Exness Gold position(s).", closedCount);
      return;
   }
}

//+------------------------------------------------------------------+
//| Build live Exness account + open positions heartbeat JSON        |
//+------------------------------------------------------------------+
string BuildHeartbeatJson()
{
   g_activeSymbol = ResolveGoldSymbol();
   MqlTick tick;
   double bid = 0.0, ask = 0.0;
   if(SymbolInfoTick(g_activeSymbol, tick))
   {
      bid = tick.bid;
      ask = tick.ask;
   }

   string positionsJson = "[";
   int added = 0;
   int total = PositionsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      long posType = PositionGetInteger(POSITION_TYPE);
      if(posType != POSITION_TYPE_BUY && posType != POSITION_TYPE_SELL) continue;

      if(added > 0) positionsJson += ",";
      double profit = PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);
      positionsJson += "{";
      positionsJson += "\\"ticket\\":\\"" + (string)ticket + "\\",";
      positionsJson += "\\"symbol\\":\\"" + JsonEsc(sym) + "\\",";
      positionsJson += "\\"direction\\":\\"" + (posType == POSITION_TYPE_BUY ? "BUY" : "SELL") + "\\",";
      positionsJson += "\\"lots\\":" + DoubleToString(PositionGetDouble(POSITION_VOLUME), 2) + ",";
      positionsJson += "\\"entryPrice\\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_OPEN), 2) + ",";
      positionsJson += "\\"currentPrice\\":" + DoubleToString(PositionGetDouble(POSITION_PRICE_CURRENT), 2) + ",";
      positionsJson += "\\"tpPrice\\":" + DoubleToString(PositionGetDouble(POSITION_TP), 2) + ",";
      positionsJson += "\\"slPrice\\":" + DoubleToString(PositionGetDouble(POSITION_SL), 2) + ",";
      positionsJson += "\\"floatingPnl\\":" + DoubleToString(profit, 2) + ",";
      positionsJson += "\\"openedAt\\":" + IntegerToString((long)PositionGetInteger(POSITION_TIME) * 1000) + ",";
      positionsJson += "\\"comment\\":\\"" + JsonEsc(PositionGetString(POSITION_COMMENT)) + "\\"";
      positionsJson += "}";
      added++;
   }
   positionsJson += "]";

   bool tradeAllowed = (AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0) &&
                       (TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) != 0) &&
                       (MQLInfoInteger(MQL_TRADE_ALLOWED) != 0);

   string json = "{";
   json += "\\"platform\\":\\"mt5\\",";
   json += "\\"login\\":\\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\\",";
   json += "\\"server\\":\\"" + JsonEsc(AccountInfoString(ACCOUNT_SERVER)) + "\\",";
   json += "\\"broker\\":\\"" + JsonEsc(AccountInfoString(ACCOUNT_COMPANY)) + "\\",";
   json += "\\"currency\\":\\"" + JsonEsc(AccountInfoString(ACCOUNT_CURRENCY)) + "\\",";
   json += "\\"leverage\\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   json += "\\"balance\\":" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2) + ",";
   json += "\\"equity\\":" + DoubleToString(AccountInfoDouble(ACCOUNT_EQUITY), 2) + ",";
   json += "\\"freeMargin\\":" + DoubleToString(AccountInfoDouble(ACCOUNT_MARGIN_FREE), 2) + ",";
   json += "\\"tradeAllowed\\":" + (tradeAllowed ? "true" : "false") + ",";
   json += "\\"symbol\\":\\"" + JsonEsc(g_activeSymbol) + "\\",";
   json += "\\"bid\\":" + DoubleToString(bid, 3) + ",";
   json += "\\"ask\\":" + DoubleToString(ask, 3) + ",";
   json += "\\"positions\\":" + positionsJson;
   json += "}";
   return json;
}

//+------------------------------------------------------------------+
//| Poll Aurum Server every second                                   |
//+------------------------------------------------------------------+
void PollServer()
{
   string resp = "";
   bool ok = PostBridgeJson("/api/ea/heartbeat", BuildHeartbeatJson(), resp);
   if(!ok)
   {
      g_connected = false;
      Comment("Aurum Free Exness Bridge\\nStatus: DISCONNECTED\\n" + g_lastStatus);
      return;
   }

   g_connected = true;
   g_lastStatus = "Connected (100% Free Forever)";

   // Process any queued command objects inside "commands":[{...},{...}]
   int arrPos = StringFind(resp, "\\"commands\\":[");
   if(arrPos >= 0)
   {
      int cursor = arrPos + 12;
      int len = StringLen(resp);
      while(cursor < len)
      {
         int objStart = StringFind(resp, "{", cursor);
         if(objStart < 0) break;
         int objEnd = StringFind(resp, "}", objStart);
         if(objEnd < 0) break;
         string block = StringSubstr(resp, objStart, objEnd - objStart + 1);
         ProcessCommandBlock(block);
         cursor = objEnd + 1;
      }
   }

   double spread = 0.0;
   MqlTick t;
   if(SymbolInfoTick(g_activeSymbol, t)) spread = t.ask - t.bid;

   Comment("Aurum Free Exness Bridge — CONNECTED\\n" +
           "Account: #" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) +
           " (" + AccountInfoString(ACCOUNT_SERVER) + ")\\n" +
           "Gold: " + g_activeSymbol + " | Spread: $" + DoubleToString(spread, 2) +
           " | Balance: $" + DoubleToString(AccountInfoDouble(ACCOUNT_BALANCE), 2));
}

int OnInit()
{
   g_activeSymbol = ResolveGoldSymbol();
   int sec = MathMax(1, MathMin(10, InpPollSeconds));
   EventSetTimer(sec);
   PollServer();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}

void OnTimer()
{
   PollServer();
}

void OnTick()
{
   // Timer handles deterministic 1-second polling even during quiet ticks
}
//+------------------------------------------------------------------+
`;
}

export function generateMt4BridgeEa(params: {
  serverUrl: string;
  bridgeKey: string;
  defaultSymbol: string;
}): string {
  const safeUrl = escapeMqlString(params.serverUrl.replace(/\/+$/, ''));
  const safeKey = escapeMqlString(params.bridgeKey);
  const safeSym = escapeMqlString(params.defaultSymbol || 'XAUUSDm');

  return `//+------------------------------------------------------------------+
//|                                          AurumExnessBridge.mq4   |
//|         100% Free Forever Direct Exness MT4 Bridge (No Trials)   |
//+------------------------------------------------------------------+
#property copyright "Aurum Signals — Free Forever Exness Bridge"
#property version   "1.00"
#property strict

input string InpServerUrl     = "${safeUrl}";   // Your Aurum App URL
input string InpBridgeKey     = "${safeKey}";   // Your Private Bridge Key
input string InpGoldSymbol    = "${safeSym}";   // Gold Symbol (XAUUSDm / XAUUSD / XAUUSDc)
input int    InpPollSeconds   = 1;              // Poll interval in seconds
input int    InpSlippagePts   = 50;             // Max slippage in points

string g_activeSymbol = "";
string g_lastStatus   = "Connecting...";

string JsonEsc(string s)
{
   StringReplace(s, "\\\\", "\\\\\\\\");
   StringReplace(s, "\\"", "\\\\\\"");
   StringReplace(s, "\\r", "");
   StringReplace(s, "\\n", " ");
   return s;
}

string ExtractJsonString(const string json, const string key, int startPos = 0)
{
   string pattern = "\\"" + key + "\\":\\"";
   int pos = StringFind(json, pattern, startPos);
   if(pos < 0) return "";
   pos += StringLen(pattern);
   int endPos = pos;
   int len = StringLen(json);
   while(endPos < len)
   {
      int ch = StringGetCharacter(json, endPos);
      if(ch == '"' && (endPos == pos || StringGetCharacter(json, endPos - 1) != '\\\\'))
         break;
      endPos++;
   }
   return StringSubstr(json, pos, endPos - pos);
}

double ExtractJsonNumber(const string json, const string key, int startPos = 0, double fallback = 0.0)
{
   string pattern = "\\"" + key + "\\":";
   int pos = StringFind(json, pattern, startPos);
   if(pos < 0) return fallback;
   pos += StringLen(pattern);
   int len = StringLen(json);
   while(pos < len && (StringGetCharacter(json, pos) == ' ' || StringGetCharacter(json, pos) == '"'))
      pos++;
   int endPos = pos;
   while(endPos < len)
   {
      int ch = StringGetCharacter(json, endPos);
      if((ch >= '0' && ch <= '9') || ch == '.' || ch == '-' || ch == '+')
         endPos++;
      else
         break;
   }
   if(endPos <= pos) return fallback;
   return StrToDouble(StringSubstr(json, pos, endPos - pos));
}

string ResolveGoldSymbol()
{
   string candidates[5];
   candidates[0] = InpGoldSymbol;
   candidates[1] = Symbol();
   candidates[2] = "XAUUSDm";
   candidates[3] = "XAUUSD";
   candidates[4] = "XAUUSDc";
   for(int i = 0; i < 5; i++)
   {
      string sym = candidates[i];
      if(StringLen(sym) < 3) continue;
      string u = sym;
      StringToUpper(u);
      if(StringFind(u, "XAU") < 0 && StringFind(u, "GOLD") < 0) continue;
      if(MarketInfo(sym, MODE_BID) > 100.0) return sym;
   }
   return InpGoldSymbol;
}

double NormalizeVolume(const string sym, double rawLots)
{
   double minVol  = MarketInfo(sym, MODE_MINLOT);
   double maxVol  = MarketInfo(sym, MODE_MAXLOT);
   double stepVol = MarketInfo(sym, MODE_LOTSTEP);
   if(minVol <= 0.0)  minVol  = 0.01;
   if(maxVol <= 0.0)  maxVol  = 100.0;
   if(stepVol <= 0.0) stepVol = 0.01;
   double clamped = MathMax(minVol, MathMin(maxVol, rawLots));
   double out = MathFloor((clamped + 1e-9) / stepVol) * stepVol;
   if(out < minVol) out = minVol;
   return NormalizeDouble(out, 2);
}

int CountOpenGoldPositions()
{
   int count = 0;
   for(int i = 0; i < OrdersTotal(); i++)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
      string u = OrderSymbol();
      StringToUpper(u);
      if(StringFind(u, "XAU") >= 0 || StringFind(u, "GOLD") >= 0) count++;
   }
   return count;
}

bool PostBridgeJson(const string path, const string body, string &responseOut)
{
   string url = InpServerUrl + path;
   string headers = "Content-Type: application/json\\r\\nX-Bridge-Key: " + InpBridgeKey + "\\r\\n";
   char postData[];
   int bytes = StringToCharArray(body, postData, 0, WHOLE_ARRAY, CP_UTF8);
   if(bytes > 0) ArrayResize(postData, bytes - 1);

   char result[];
   string resultHeaders;
   ResetLastError();
   int code = WebRequest("POST", url, headers, 6000, postData, result, resultHeaders);
   if(code == -1)
   {
      int err = GetLastError();
      g_lastStatus = (err == 4060)
         ? "Enable WebRequest URL in Tools -> Options -> Expert Advisors: " + InpServerUrl
         : "Network error #" + IntegerToString(err);
      return false;
   }
   responseOut = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   return (code >= 200 && code < 300);
}

void SendAck(const string cmdId, bool ok, const string ticket, double fillPrice, double tp, double sl, const string msg, int closedCount = 0)
{
   string payload = "{";
   payload += "\\"commandId\\":\\"" + JsonEsc(cmdId) + "\\",";
   payload += "\\"ok\\":" + (ok ? "true" : "false") + ",";
   payload += "\\"ticket\\":\\"" + JsonEsc(ticket) + "\\",";
   payload += "\\"fillPrice\\":" + DoubleToString(fillPrice, 2) + ",";
   payload += "\\"tpPrice\\":" + DoubleToString(tp, 2) + ",";
   payload += "\\"slPrice\\":" + DoubleToString(sl, 2) + ",";
   payload += "\\"closedCount\\":" + IntegerToString(closedCount) + ",";
   payload += "\\"message\\":\\"" + JsonEsc(msg) + "\\"";
   payload += "}";
   string resp = "";
   PostBridgeJson("/api/ea/ack", payload, resp);
}

void ProcessCommandBlock(const string cmdJson)
{
   string cmdId = ExtractJsonString(cmdJson, "commandId");
   string type  = ExtractJsonString(cmdJson, "type");
   if(StringLen(cmdId) == 0 || StringLen(type) == 0) return;

   if(type == "OPEN")
   {
      string sym     = ExtractJsonString(cmdJson, "symbol");
      string dir     = ExtractJsonString(cmdJson, "direction");
      double rawLots = ExtractJsonNumber(cmdJson, "lots", 0, 0.01);
      double tpReq   = ExtractJsonNumber(cmdJson, "tpPrice", 0, 0.0);
      double slReq   = ExtractJsonNumber(cmdJson, "slPrice", 0, 0.0);
      double tpDist  = ExtractJsonNumber(cmdJson, "targetTpDist", 0, 0.0);
      double slDist  = ExtractJsonNumber(cmdJson, "targetSlDist", 0, 0.0);
      int maxOpen    = (int)ExtractJsonNumber(cmdJson, "maxOpenPositions", 0, 1);
      int isAuto     = (int)ExtractJsonNumber(cmdJson, "isAuto", 0, 1);
      int magic      = (int)ExtractJsonNumber(cmdJson, "magic", 0, 77088);
      string comment = ExtractJsonString(cmdJson, "comment");

      if(MarketInfo(sym, MODE_BID) <= 100.0) sym = g_activeSymbol;
      if(isAuto == 1 && maxOpen > 0 && CountOpenGoldPositions() >= maxOpen)
      {
         SendAck(cmdId, false, "", 0, tpReq, slReq, "SKIPPED: Max open Gold trades already active on Exness.");
         return;
      }

      RefreshRates();
      double ask = MarketInfo(sym, MODE_ASK);
      double bid = MarketInfo(sym, MODE_BID);
      int digits = (int)MarketInfo(sym, MODE_DIGITS);
      double lots = NormalizeVolume(sym, rawLots);
      double price = (dir == "BUY") ? ask : bid;

      double tp = tpReq;
      double sl = slReq;
      if(tpDist >= 0.5 && slDist >= 0.5)
      {
         tp = (dir == "BUY") ? (price + tpDist) : (price - tpDist);
         sl = (dir == "BUY") ? (price - slDist) : (price + slDist);
      }
      tp = NormalizeDouble(tp, digits);
      sl = NormalizeDouble(sl, digits);

      int cmd = (dir == "BUY") ? OP_BUY : OP_SELL;
      int ticket = OrderSend(sym, cmd, lots, price, InpSlippagePts, sl, tp, comment, magic, 0, clrNONE);
      if(ticket < 0)
      {
         SendAck(cmdId, false, "", price, tp, sl, "Exness MT4 rejected order (error #" + IntegerToString(GetLastError()) + ")");
         return;
      }
      SendAck(cmdId, true, IntegerToString(ticket), price, tp, sl, "Filled on Exness MT4 @ $" + DoubleToString(price, 2) + " · Ticket #" + IntegerToString(ticket));
      return;
   }

   if(type == "CLOSE")
   {
      int ticket = (int)StringToInteger(ExtractJsonString(cmdJson, "ticket"));
      if(!OrderSelect(ticket, SELECT_BY_TICKET))
      {
         SendAck(cmdId, false, IntegerToString(ticket), 0, 0, 0, "Position not found on Exness MT4.");
         return;
      }
      RefreshRates();
      double closePx = (OrderType() == OP_BUY) ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
      bool ok = OrderClose(ticket, OrderLots(), closePx, InpSlippagePts, clrNONE);
      SendAck(cmdId, ok, IntegerToString(ticket), closePx, 0, 0, ok ? "Closed Exness MT4 #" + IntegerToString(ticket) : "Failed to close #" + IntegerToString(ticket), ok ? 1 : 0);
      return;
   }

   if(type == "CLOSE_ALL")
   {
      int closedCount = 0;
      RefreshRates();
      for(int i = OrdersTotal() - 1; i >= 0; i--)
      {
         if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) continue;
         if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
         string u = OrderSymbol();
         StringToUpper(u);
         if(StringFind(u, "XAU") < 0 && StringFind(u, "GOLD") < 0) continue;
         double closePx = (OrderType() == OP_BUY) ? MarketInfo(OrderSymbol(), MODE_BID) : MarketInfo(OrderSymbol(), MODE_ASK);
         if(OrderClose(OrderTicket(), OrderLots(), closePx, InpSlippagePts, clrNONE)) closedCount++;
      }
      SendAck(cmdId, true, "", 0, 0, 0, "Closed " + IntegerToString(closedCount) + " open Exness Gold position(s).", closedCount);
      return;
   }
}

string BuildHeartbeatJson()
{
   g_activeSymbol = ResolveGoldSymbol();
   RefreshRates();
   double bid = MarketInfo(g_activeSymbol, MODE_BID);
   double ask = MarketInfo(g_activeSymbol, MODE_ASK);

   string positionsJson = "[";
   int added = 0;
   for(int i = 0; i < OrdersTotal(); i++)
   {
      if(!OrderSelect(i, SELECT_BY_POS, MODE_TRADES)) continue;
      if(OrderType() != OP_BUY && OrderType() != OP_SELL) continue;
      if(added > 0) positionsJson += ",";
      double profit = OrderProfit() + OrderSwap() + OrderCommission();
      positionsJson += "{";
      positionsJson += "\\"ticket\\":\\"" + IntegerToString(OrderTicket()) + "\\",";
      positionsJson += "\\"symbol\\":\\"" + JsonEsc(OrderSymbol()) + "\\",";
      positionsJson += "\\"direction\\":\\"" + (OrderType() == OP_BUY ? "BUY" : "SELL") + "\\",";
      positionsJson += "\\"lots\\":" + DoubleToString(OrderLots(), 2) + ",";
      positionsJson += "\\"entryPrice\\":" + DoubleToString(OrderOpenPrice(), 2) + ",";
      positionsJson += "\\"currentPrice\\":" + DoubleToString(OrderClosePrice(), 2) + ",";
      positionsJson += "\\"tpPrice\\":" + DoubleToString(OrderTakeProfit(), 2) + ",";
      positionsJson += "\\"slPrice\\":" + DoubleToString(OrderStopLoss(), 2) + ",";
      positionsJson += "\\"floatingPnl\\":" + DoubleToString(profit, 2) + ",";
      positionsJson += "\\"openedAt\\":" + IntegerToString((long)OrderOpenTime() * 1000) + ",";
      positionsJson += "\\"comment\\":\\"" + JsonEsc(OrderComment()) + "\\"";
      positionsJson += "}";
      added++;
   }
   positionsJson += "]";

   string json = "{";
   json += "\\"platform\\":\\"mt4\\",";
   json += "\\"login\\":\\"" + IntegerToString(AccountNumber()) + "\\",";
   json += "\\"server\\":\\"" + JsonEsc(AccountServer()) + "\\",";
   json += "\\"broker\\":\\"" + JsonEsc(AccountCompany()) + "\\",";
   json += "\\"currency\\":\\"" + JsonEsc(AccountCurrency()) + "\\",";
   json += "\\"leverage\\":" + IntegerToString(AccountLeverage()) + ",";
   json += "\\"balance\\":" + DoubleToString(AccountBalance(), 2) + ",";
   json += "\\"equity\\":" + DoubleToString(AccountEquity(), 2) + ",";
   json += "\\"freeMargin\\":" + DoubleToString(AccountFreeMargin(), 2) + ",";
   json += "\\"tradeAllowed\\":" + (IsTradeAllowed() ? "true" : "false") + ",";
   json += "\\"symbol\\":\\"" + JsonEsc(g_activeSymbol) + "\\",";
   json += "\\"bid\\":" + DoubleToString(bid, 3) + ",";
   json += "\\"ask\\":" + DoubleToString(ask, 3) + ",";
   json += "\\"positions\\":" + positionsJson;
   json += "}";
   return json;
}

void PollServer()
{
   string resp = "";
   if(!PostBridgeJson("/api/ea/heartbeat", BuildHeartbeatJson(), resp))
   {
      Comment("Aurum Free Exness MT4 Bridge\\nStatus: DISCONNECTED\\n" + g_lastStatus);
      return;
   }
   int arrPos = StringFind(resp, "\\"commands\\":[");
   if(arrPos >= 0)
   {
      int cursor = arrPos + 12;
      int len = StringLen(resp);
      while(cursor < len)
      {
         int objStart = StringFind(resp, "{", cursor);
         if(objStart < 0) break;
         int objEnd = StringFind(resp, "}", objStart);
         if(objEnd < 0) break;
         ProcessCommandBlock(StringSubstr(resp, objStart, objEnd - objStart + 1));
         cursor = objEnd + 1;
      }
   }
   Comment("Aurum Free Exness MT4 Bridge — CONNECTED\\nAccount #" + IntegerToString(AccountNumber()) + " (" + AccountServer() + ")");
}

int OnInit()
{
   g_activeSymbol = ResolveGoldSymbol();
   EventSetTimer(MathMax(1, MathMin(10, InpPollSeconds)));
   PollServer();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}

void OnTimer()
{
   PollServer();
}
//+------------------------------------------------------------------+
`;
}
