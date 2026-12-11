"""
Aurum Signals — 100% Free Forever Self-Hosted Exness MT5 Bridge.
Connects directly to your private MetaTrader 5 terminal (mt5-terminal:8001 via mt5linux,
or native MetaTrader5 on Windows) using ONLY Server, Login, and Password — zero paid APIs,
zero trial expirations ever.
"""

import hmac
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    from mt5linux import MetaTrader5 as Mt5LinuxClient  # type: ignore
except ImportError:
    Mt5LinuxClient = None

try:
    import MetaTrader5 as NativeMt5  # type: ignore
except ImportError:
    NativeMt5 = None

BRIDGE_SECRET = os.environ.get("MT5_BRIDGE_SECRET", "").strip()
PORT = int(os.environ.get("PORT", "8000"))
MT5_HOST = os.environ.get("MT5_HOST", "mt5-terminal").strip() or "mt5-terminal"
MT5_PORT = int(os.environ.get("MT5_PORT", "8001"))
MT5_TERMINAL_PATH = os.environ.get("MT5_TERMINAL_PATH", "").strip()

_mt5_lock = threading.Lock()
_mt5_client = None
_active_session = None  # (login, server)


def verify_secret(provided: str) -> bool:
    if not BRIDGE_SECRET:
        return True
    return hmac.compare_digest(provided.encode("utf-8"), BRIDGE_SECRET.encode("utf-8"))


def get_mt5_client(force_reconnect: bool = False):
    global _mt5_client
    if NativeMt5 is not None and not os.environ.get("MT5_HOST"):
        return NativeMt5, None

    if Mt5LinuxClient is None:
        if NativeMt5 is not None:
            return NativeMt5, None
        return None, "Neither mt5linux nor MetaTrader5 package is installed in this container."

    if force_reconnect or _mt5_client is None:
        try:
            _mt5_client = Mt5LinuxClient(host=MT5_HOST, port=MT5_PORT)
        except Exception as exc:
            _mt5_client = None
            return None, (
                f"Self-hosted MT5 terminal ({MT5_HOST}:{MT5_PORT}) is still starting up. "
                f"Wait ~20 seconds and click Confirm again. ({exc})"
            )
    return _mt5_client, None


def ensure_mt5_login(login: int, password: str, server: str):
    global _active_session, _mt5_client
    mt5, err = get_mt5_client(False)
    if mt5 is None:
        return None, err

    try:
        # Check if already logged into this exact account
        if _active_session == (login, server):
            info = mt5.account_info()
            if info is not None and int(info.login) == login:
                return mt5, None

        init_kwargs = {"login": login, "password": password, "server": server}
        if MT5_TERMINAL_PATH:
            init_kwargs["path"] = MT5_TERMINAL_PATH

        initialized = False
        try:
            initialized = bool(mt5.initialize(**init_kwargs))
        except TypeError:
            # Older mt5linux wrapper signature without login kwargs
            initialized = False

        if not initialized:
            fallback_kwargs = {"path": MT5_TERMINAL_PATH} if MT5_TERMINAL_PATH else {}
            if not mt5.initialize(**fallback_kwargs):
                mt5, err = get_mt5_client(True)
                if mt5 is None or not mt5.initialize(**fallback_kwargs):
                    last_err = mt5.last_error() if mt5 is not None else err
                    return None, f"MT5 terminal is still initializing ({last_err}). Please wait 15 seconds and try again."

        authorized = mt5.login(login=login, password=password, server=server)
        if not authorized:
            info_check = mt5.account_info()
            if info_check is None or int(info_check.login) != login:
                last_err = mt5.last_error()
                return None, f"Exness rejected login #{login} on {server} ({last_err}). Double-check Server, Login, and Trading Password."

        _active_session = (login, server)
        return mt5, None
    except Exception as exc:
        _mt5_client = None
        _active_session = None
        return None, f"Temporary connection reset to MT5 terminal: {exc}"


def resolve_gold_symbol(mt5, requested: str) -> str:
    candidates = [requested, "XAUUSDm", "XAUUSD", "XAUUSDc", "GOLDm", "GOLD"]
    for sym in candidates:
        if not sym:
            continue
        try:
            if mt5.symbol_select(sym, True):
                tick = mt5.symbol_info_tick(sym)
                if tick is not None and float(tick.bid) > 100.0:
                    return sym
        except Exception:
            continue
    return requested


class BridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        # Never log request bodies or credentials
        return

    def _send_json(self, code: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 32768:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        if self.path == "/health":
            self._send_json(
                200,
                {
                    "ok": True,
                    "mt5Available": Mt5LinuxClient is not None or NativeMt5 is not None,
                    "mt5Host": MT5_HOST,
                    "mt5Port": MT5_PORT,
                },
            )
            return
        self._send_json(404, {"ok": False, "error": "Not found"})

    def do_POST(self):
        if not verify_secret(self.headers.get("X-Bridge-Secret", "")):
            self._send_json(401, {"ok": False, "error": "Unauthorized"})
            return

        try:
            data = self._read_json()
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON body"})
            return

        login_raw = str(data.get("login", "")).strip()
        password = str(data.get("password", "")).strip()
        server = str(data.get("server", "")).strip()
        requested_symbol = str(data.get("symbol", "XAUUSDm")).strip() or "XAUUSDm"

        if not login_raw.isdigit() or not password or not server:
            self._send_json(400, {"ok": False, "error": "Server, Login, and Password are required."})
            return

        login = int(login_raw)

        with _mt5_lock:
            mt5, err = ensure_mt5_login(login, password, server)
            if mt5 is None:
                self._send_json(400, {"ok": False, "error": err})
                return

            symbol = resolve_gold_symbol(mt5, requested_symbol)

            if self.path == "/connect":
                # Wait briefly after a fresh login so MT5 finishes syncing real Exness balance & equity
                info = mt5.account_info()
                for _ in range(10):
                    if info is not None and int(info.login) == login and (float(info.balance) > 0 or float(info.equity) > 0):
                        break
                    time.sleep(0.25)
                    info = mt5.account_info()
                if info is None:
                    self._send_json(400, {"ok": False, "error": "Connected, but could not read Exness account balance yet. Try again in a moment."})
                    return
                tick = mt5.symbol_info_tick(symbol)
                positions = mt5.positions_get() or []
                pos_list = []
                for p in positions:
                    is_buy = p.type == mt5.POSITION_TYPE_BUY
                    pos_list.append(
                        {
                            "ticket": str(p.ticket),
                            "symbol": str(p.symbol),
                            "direction": "BUY" if is_buy else "SELL",
                            "lots": round(float(p.volume), 2),
                            "entryPrice": round(float(p.price_open), 2),
                            "currentPrice": round(float(p.price_current), 2),
                            "tpPrice": round(float(p.tp), 2),
                            "slPrice": round(float(p.sl), 2),
                            "floatingPnl": round(float(p.profit) + float(p.swap), 2),
                            "openedAt": int(p.time) * 1000,
                            "engineName": str(p.comment or "Exness MT5"),
                            "timeframe": "1m",
                            "isPractice": False,
                        }
                    )
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "login": str(info.login),
                        "balance": round(float(info.balance), 2),
                        "equity": round(float(info.equity), 2),
                        "freeMargin": round(float(info.margin_free), 2),
                        "leverage": int(info.leverage),
                        "currency": str(info.currency),
                        "broker": str(info.company),
                        "server": str(info.server),
                        "symbol": symbol,
                        "bid": round(float(tick.bid), 3) if tick is not None else 0.0,
                        "ask": round(float(tick.ask), 3) if tick is not None else 0.0,
                        "positions": pos_list,
                    },
                )
                return

            if self.path == "/trade":
                action = str(data.get("action", "")).upper()
                volume = round(max(0.01, float(data.get("volume", 0.01))), 2)
                sl = float(data.get("stopLoss", 0.0))
                tp = float(data.get("takeProfit", 0.0))
                tp_dist = float(data.get("targetTpDist", 0.0))
                sl_dist = float(data.get("targetSlDist", 0.0))
                max_open = int(data.get("maxOpenPositions", 1))
                magic = int(data.get("magic", 77088))
                comment = str(data.get("comment", "Aurum Signals"))[:31]

                if action not in ("BUY", "SELL"):
                    self._send_json(400, {"ok": False, "error": "Invalid order action"})
                    return

                if not mt5.symbol_select(symbol, True):
                    self._send_json(400, {"ok": False, "error": f"Symbol {symbol} not available on {server}"})
                    return

                positions = mt5.positions_get() or []
                open_gold = [p for p in positions if "XAU" in str(p.symbol).upper() or "GOLD" in str(p.symbol).upper()]
                if len(open_gold) >= max_open:
                    self._send_json(
                        200,
                        {
                            "ok": False,
                            "skipped": True,
                            "error": f"Max open Gold trades ({max_open}) already active on Exness.",
                        },
                    )
                    return

                tick = mt5.symbol_info_tick(symbol)
                if tick is None:
                    self._send_json(400, {"ok": False, "error": f"Could not fetch live quote for {symbol}"})
                    return

                price = float(tick.ask) if action == "BUY" else float(tick.bid)
                if tp_dist >= 0.5 and sl_dist >= 0.5:
                    tp = price + tp_dist if action == "BUY" else price - tp_dist
                    sl = price - sl_dist if action == "BUY" else price + sl_dist
                order_type = mt5.ORDER_TYPE_BUY if action == "BUY" else mt5.ORDER_TYPE_SELL

                request = {
                    "action": mt5.TRADE_ACTION_DEAL,
                    "symbol": symbol,
                    "volume": volume,
                    "type": order_type,
                    "price": price,
                    "sl": round(sl, 2),
                    "tp": round(tp, 2),
                    "deviation": 40,
                    "magic": magic,
                    "comment": comment,
                    "type_time": mt5.ORDER_TIME_GTC,
                    "type_filling": mt5.ORDER_FILLING_IOC,
                }
                result = mt5.order_send(request)
                if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
                    request["type_filling"] = mt5.ORDER_FILLING_FOK
                    result = mt5.order_send(request)

                if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
                    code = getattr(result, "retcode", -1)
                    msg = getattr(result, "comment", "Order rejected by Exness")
                    self._send_json(400, {"ok": False, "error": f"Exness rejected order (code {code}): {msg}"})
                    return

                self._send_json(
                    200,
                    {
                        "ok": True,
                        "orderId": str(result.order),
                        "fillPrice": float(result.price) if result.price else price,
                        "tpPrice": round(tp, 2),
                        "slPrice": round(sl, 2),
                    },
                )
                return

            if self.path == "/close":
                ticket_raw = str(data.get("ticket", "")).strip()
                if not ticket_raw.isdigit():
                    self._send_json(400, {"ok": False, "error": "Invalid ticket"})
                    return
                ticket_num = int(ticket_raw)
                positions = mt5.positions_get(ticket=ticket_num) or []
                if not positions:
                    self._send_json(404, {"ok": False, "error": f"Position #{ticket_num} not found"})
                    return
                pos = positions[0]
                tick = mt5.symbol_info_tick(pos.symbol)
                if tick is None:
                    self._send_json(400, {"ok": False, "error": "Could not read quote to close position"})
                    return
                is_buy = pos.type == mt5.POSITION_TYPE_BUY
                close_req = {
                    "action": mt5.TRADE_ACTION_DEAL,
                    "symbol": pos.symbol,
                    "volume": float(pos.volume),
                    "type": mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY,
                    "position": pos.ticket,
                    "price": float(tick.bid) if is_buy else float(tick.ask),
                    "deviation": 40,
                    "magic": pos.magic,
                    "comment": "Aurum Close",
                    "type_time": mt5.ORDER_TIME_GTC,
                    "type_filling": mt5.ORDER_FILLING_IOC,
                }
                res = mt5.order_send(close_req)
                if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
                    self._send_json(400, {"ok": False, "error": f"Failed to close #{ticket_num}"})
                    return
                self._send_json(200, {"ok": True, "message": f"Closed Exness position #{ticket_num}."})
                return

            if self.path == "/close-all":
                positions = mt5.positions_get() or []
                closed = 0
                for pos in positions:
                    sym_u = str(pos.symbol).upper()
                    if "XAU" not in sym_u and "GOLD" not in sym_u:
                        continue
                    tick = mt5.symbol_info_tick(pos.symbol)
                    if tick is None:
                        continue
                    is_buy = pos.type == mt5.POSITION_TYPE_BUY
                    close_req = {
                        "action": mt5.TRADE_ACTION_DEAL,
                        "symbol": pos.symbol,
                        "volume": float(pos.volume),
                        "type": mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY,
                        "position": pos.ticket,
                        "price": float(tick.bid) if is_buy else float(tick.ask),
                        "deviation": 40,
                        "magic": pos.magic,
                        "comment": "Aurum Stop Close",
                        "type_time": mt5.ORDER_TIME_GTC,
                        "type_filling": mt5.ORDER_FILLING_IOC,
                    }
                    res = mt5.order_send(close_req)
                    if res is not None and res.retcode == mt5.TRADE_RETCODE_DONE:
                        closed += 1
                self._send_json(200, {"ok": True, "closedCount": closed})
                return

            self._send_json(404, {"ok": False, "error": "Not found"})


if __name__ == "__main__":
    httpd = ThreadingHTTPServer(("0.0.0.0", PORT), BridgeHandler)
    print(f"[Aurum Free MT5 Bridge] Listening on 0.0.0.0:{PORT} -> {MT5_HOST}:{MT5_PORT}")
    httpd.serve_forever()
