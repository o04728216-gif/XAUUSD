"""
Aurum Signals — Private Internal Exness MT5 Bridge Sidecar for Coolify.
Runs on a private Docker Compose network (not exposed publicly) so Aurum Signals
can connect to Exness using ONLY Server, Login, and Password — zero extra tokens!
"""

import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    import MetaTrader5 as mt5  # type: ignore
except ImportError:
    mt5 = None

BRIDGE_SECRET = os.environ.get("MT5_BRIDGE_SECRET", "").strip()
PORT = int(os.environ.get("PORT", "8000"))
MT5_TERMINAL_PATH = os.environ.get("MT5_TERMINAL_PATH", "").strip()


def verify_secret(provided: str) -> bool:
    if not BRIDGE_SECRET:
        return True
    return hmac.compare_digest(provided.encode("utf-8"), BRIDGE_SECRET.encode("utf-8"))


def ensure_mt5_login(login: int, password: str, server: str):
    if mt5 is None:
        return False, "MetaTrader5 Python package is not installed in this container."
    init_kwargs = {"login": login, "password": password, "server": server}
    if MT5_TERMINAL_PATH:
        init_kwargs["path"] = MT5_TERMINAL_PATH
    if not mt5.initialize(**init_kwargs):
        err = mt5.last_error()
        return False, f"Exness MT5 login failed on {server}: {err}"
    if not mt5.login(login=login, password=password, server=server):
        err = mt5.last_error()
        return False, f"Exness rejected credentials on {server}: {err}"
    return True, None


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
            self._send_json(200, {"ok": True, "mt5Available": mt5 is not None})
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
        symbol = str(data.get("symbol", "XAUUSDm")).strip()

        if not login_raw.isdigit() or not password or not server:
            self._send_json(400, {"ok": False, "error": "Server, Login, and Password are required."})
            return

        login = int(login_raw)
        ok, err = ensure_mt5_login(login, password, server)
        if not ok:
            self._send_json(400, {"ok": False, "error": err})
            return

        if self.path == "/connect":
            info = mt5.account_info()
            if info is None:
                self._send_json(400, {"ok": False, "error": "Connected, but could not read Exness account info."})
                return
            mt5.symbol_select(symbol, True)
            self._send_json(
                200,
                {
                    "ok": True,
                    "balance": float(info.balance),
                    "equity": float(info.equity),
                    "freeMargin": float(info.margin_free),
                    "leverage": int(info.leverage),
                    "currency": str(info.currency),
                    "broker": str(info.company),
                    "server": str(info.server),
                },
            )
            return

        if self.path == "/trade":
            action = str(data.get("action", "")).upper()
            volume = round(max(0.01, float(data.get("volume", 0.01))), 2)
            sl = float(data.get("stopLoss", 0.0))
            tp = float(data.get("takeProfit", 0.0))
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
            open_gold = [p for p in positions if "XAU" in str(p.symbol).upper()]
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
            order_type = mt5.ORDER_TYPE_BUY if action == "BUY" else mt5.ORDER_TYPE_SELL

            request = {
                "action": mt5.TRADE_ACTION_DEAL,
                "symbol": symbol,
                "volume": volume,
                "type": order_type,
                "price": price,
                "sl": round(sl, 2),
                "tp": round(tp, 2),
                "deviation": 30,
                "magic": magic,
                "comment": comment,
                "type_time": mt5.ORDER_TIME_GTC,
                "type_filling": mt5.ORDER_FILLING_IOC,
            }
            result = mt5.order_send(request)
            if result is None or result.retcode != mt5.TRADE_RETCODE_DONE:
                # Fallback to FOK filling mode if Exness server requires FOK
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
                },
            )
            return

        if self.path == "/close-all":
            positions = mt5.positions_get() or []
            closed = 0
            for pos in positions:
                if "XAU" not in str(pos.symbol).upper():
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
                    "deviation": 30,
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
    print(f"[Aurum MT5 Bridge] Listening on 0.0.0.0:{PORT}")
    httpd.serve_forever()
