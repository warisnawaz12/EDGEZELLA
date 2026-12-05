#property strict
#property version   "1.00"
#property description "EDGEZELLA PRO MT5 closed-deal sync"

input string InpEndpoint = "https://pamiwnbmkwkpcklyavqs.supabase.co/functions/v1/mt5-sync";
input string InpConnectionToken = "PASTE_EDGEZELLA_TOKEN_HERE";
input int    InpHistoryDays = 30;
input int    InpTimerSeconds = 30;

datetime g_lastScan = 0;
int g_scanNumber = 0;

string JsonEscape(const string value)
{
   string out = value;
   StringReplace(out, "\\", "\\\\");
   StringReplace(out, "\"", "\\\"");
   StringReplace(out, "\r", "");
   StringReplace(out, "\n", " ");
   return out;
}

string IsoTime(const datetime value)
{
   MqlDateTime dt;
   TimeToStruct(value, dt);
   return StringFormat("%04d-%02d-%02dT%02d:%02d:%02d",
                       dt.year, dt.mon, dt.day, dt.hour, dt.min, dt.sec);
}

double FindEntryPrice(const long position_id, const datetime close_time)
{
   double price = 0.0;
   datetime earliest = 0;
   const int total = HistoryDealsTotal();
   for(int i = 0; i < total; i++)
   {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      if((long)HistoryDealGetInteger(ticket, DEAL_POSITION_ID) != position_id) continue;
      ENUM_DEAL_ENTRY entry = (ENUM_DEAL_ENTRY)HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_IN) continue;
      datetime t = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
      if(t <= close_time && (earliest == 0 || t < earliest))
      {
         earliest = t;
         price = HistoryDealGetDouble(ticket, DEAL_PRICE);
      }
   }
   return price;
}

bool SendDeal(const ulong ticket)
{
   string token = InpConnectionToken;
   if(StringFind(token, "ezmt5_") != 0)
      return false;

   string symbol = HistoryDealGetString(ticket, DEAL_SYMBOL);
   ENUM_DEAL_TYPE deal_type = (ENUM_DEAL_TYPE)HistoryDealGetInteger(ticket, DEAL_TYPE);
   ENUM_DEAL_ENTRY deal_entry = (ENUM_DEAL_ENTRY)HistoryDealGetInteger(ticket, DEAL_ENTRY);
   if(deal_entry != DEAL_ENTRY_OUT && deal_entry != DEAL_ENTRY_OUT_BY && deal_entry != DEAL_ENTRY_INOUT)
      return false;
   if(deal_type != DEAL_TYPE_BUY && deal_type != DEAL_TYPE_SELL)
      return false;

   // A SELL close deal closes a BUY/LONG position; a BUY close deal closes SHORT.
   string side = (deal_type == DEAL_TYPE_SELL) ? "LONG" : "SHORT";
   long position_id = (long)HistoryDealGetInteger(ticket, DEAL_POSITION_ID);
   datetime close_time = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
   double exit_price = HistoryDealGetDouble(ticket, DEAL_PRICE);
   double entry_price = FindEntryPrice(position_id, close_time);
   if(entry_price <= 0.0) entry_price = exit_price;

   double profit = HistoryDealGetDouble(ticket, DEAL_PROFIT);
   double commission = HistoryDealGetDouble(ticket, DEAL_COMMISSION);
   double swap = HistoryDealGetDouble(ticket, DEAL_SWAP);
   double pnl = profit + commission + swap;
   double volume = HistoryDealGetDouble(ticket, DEAL_VOLUME);
   long login = AccountInfoInteger(ACCOUNT_LOGIN);
   long tradeMode = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   string accountType = (tradeMode == ACCOUNT_TRADE_MODE_REAL) ? "REAL" : "DEMO";
   string date = StringSubstr(IsoTime(close_time), 0, 10);

   string trade = "{";
   trade += "\"account_type\":\"" + accountType + "\",";
   trade += "\"external_id\":\"" + (string)ticket + "\",";
   trade += "\"position_id\":\"" + (string)position_id + "\",";
   trade += "\"mt5_login\":\"" + (string)login + "\",";
   trade += "\"symbol\":\"" + JsonEscape(symbol) + "\",";
   trade += "\"side\":\"" + side + "\",";
   trade += "\"date\":\"" + date + "\",";
   trade += "\"close_time\":\"" + IsoTime(close_time) + "\",";
   trade += "\"entry\":" + DoubleToString(entry_price, 8) + ",";
   trade += "\"exit\":" + DoubleToString(exit_price, 8) + ",";
   trade += "\"volume\":" + DoubleToString(volume, 2) + ",";
   trade += "\"profit\":" + DoubleToString(profit, 2) + ",";
   trade += "\"commission\":" + DoubleToString(commission, 2) + ",";
   trade += "\"swap\":" + DoubleToString(swap, 2) + ",";
   trade += "\"pnl\":" + DoubleToString(pnl, 2) + ",";
   trade += "\"comment\":\"" + JsonEscape(HistoryDealGetString(ticket, DEAL_COMMENT)) + "\"";
   trade += "}";

   string payload = "{\"action\":\"ingest_trade\",\"token\":\"" +
                    JsonEscape(token) + "\",\"trade\":" + trade + "}";

   char data[];
   int copied = StringToCharArray(payload, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(copied > 0) ArrayResize(data, copied - 1);
   char response[];
   string response_headers;
   string headers = "Content-Type: application/json\r\n";
   ResetLastError();
   int status = WebRequest("POST", InpEndpoint, headers, 10000, data, response, response_headers);
   if(status == -1)
   {
      Print("EDGEZELLA: WebRequest failed. Error ", GetLastError(),
            ". Add the Supabase function URL to MT5 WebRequest allowed URLs.");
      return false;
   }
   string response_text = CharArrayToString(response, 0, -1, CP_UTF8);
   if(status < 200 || status >= 300)
   {
      Print("EDGEZELLA: server returned ", status, " — ", response_text);
      return false;
   }
   if(StringFind(response_text, "\"ok\":true") < 0)
   {
      Print("EDGEZELLA: unexpected response — ", response_text);
      return false;
   }
   return true;
}

void ScanHistory()
{
   datetime to_time = TimeCurrent();
   datetime from_time = to_time - (datetime)(MathMax(1, InpHistoryDays) * 86400);
   if(!HistorySelect(from_time, to_time))
   {
      Print("EDGEZELLA: Could not select MT5 history. Error ", GetLastError());
      return;
   }

   int sent = 0;
   int closing = 0;
   int total = HistoryDealsTotal();
   g_scanNumber++;
   Print("EDGEZELLA: scan #", g_scanNumber, " started; history deals found: ", total);
   for(int i = 0; i < total; i++)
   {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;
      ENUM_DEAL_ENTRY entry = (ENUM_DEAL_ENTRY)HistoryDealGetInteger(ticket, DEAL_ENTRY);
      if(entry != DEAL_ENTRY_OUT && entry != DEAL_ENTRY_OUT_BY && entry != DEAL_ENTRY_INOUT) continue;
      closing++;
      if(SendDeal(ticket)) sent++;
   }
   Print("EDGEZELLA: scan #", g_scanNumber, " finished; closing deals: ", closing, "; synced: ", sent);
   g_lastScan = TimeCurrent();
}

int OnInit()
{
   Print("EDGEZELLA: EA OnInit started on ", _Symbol, " / ", EnumToString(_Period), "; login ", AccountInfoInteger(ACCOUNT_LOGIN));
   if(StringFind(InpConnectionToken, "ezmt5_") != 0)
   {
      Print("EDGEZELLA: Set InpConnectionToken in EA inputs before use.");
      return INIT_PARAMETERS_INCORRECT;
   }
   int timerSeconds = (int)MathMax(10, InpTimerSeconds);
   if(!EventSetTimer(timerSeconds))
      Print("EDGEZELLA: timer setup failed. Error ", GetLastError());
   else
      Print("EDGEZELLA: timer active every ", timerSeconds, " seconds.");
   ScanHistory();
   return INIT_SUCCEEDED;
}

void OnDeinit(const int reason)
{
   EventKillTimer();
}

void OnTimer()
{
   ScanHistory();
}

void OnTick()
{
   // Timer drives history sync; no per-tick network requests.
}
