"""Run the real HTTP handler over byte streams when a sandbox forbids bind()."""
from contextlib import closing
from http.client import HTTPConnection
from io import BytesIO
import json
import os
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import server


class Stream:
    def __init__(self, incoming=b""):
        self.incoming = incoming
        self.outgoing = BytesIO()

    def makefile(self, mode, *args):
        assert mode == "rb"
        return BytesIO(self.incoming)

    def sendall(self, data):
        self.outgoing.write(data)

    def settimeout(self, timeout):
        pass

    def close(self):
        pass


class TestServer(server.LocalServer):
    in_memory = False

    def server_bind(self):
        try:
            super().server_bind()
        except PermissionError:
            self.in_memory = True
            self.server_port = self.server_address[1] or 7590
            if __name__ == "__main__":
                print("stdio ", end="")

    def server_activate(self):
        if not self.in_memory:
            super().server_activate()

    def exchange(self, method, path, body=None, headers=None):
        # Let http.client generate actual HTTP bytes, including the Host and
        # Content-Length headers. Only the transport changes in a sandbox.
        with closing(HTTPConnection("127.0.0.1", self.server_port, timeout=5)) as client:
            if self.in_memory:
                client.sock = Stream()
            client.request(method, path, body=body, headers=headers or {})
            if self.in_memory:
                peer = Stream(client.sock.outgoing.getvalue())
                self.finish_request(peer, ("127.0.0.1", 0))
                client.sock.incoming = peer.outgoing.getvalue()
            response = client.getresponse()
            return response.status, response.read(), response.headers

    def serve_forever(self, *args):
        if not self.in_memory:
            return super().serve_forever(*args)
        for line in sys.stdin:
            request = json.loads(line)
            if isinstance(request.get("body"), str):
                request["body"] = request["body"].encode()
            status, body, headers = self.exchange(**request)
            print(server.dumps(dict(status=status, body=body.decode(), headers=dict(headers))), flush=True)


if __name__ == "__main__":
    if not os.environ.get("WORDS_HOME"):
        raise SystemExit("Tests require a temporary WORDS_HOME")
    server.LocalServer = TestServer
    server.main()
