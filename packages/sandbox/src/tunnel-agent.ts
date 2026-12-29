// Runs inside the container. Connects frames arriving on stdin to the app's port.
import { connect, type Socket } from "node:net";
import { CLOSE, createFrameReader, DATA, encodeFrame, OPEN } from "./frames.ts";

const port = Number(process.argv[2]);
const sockets = new Map<number, Socket>();

function open(id: number) {
  const socket = connect(port, "127.0.0.1");
  sockets.set(id, socket);
  socket.on("data", (data) => process.stdout.write(encodeFrame(id, DATA, data)));
  socket.on("error", () => {});
  socket.on("close", () => {
    if (sockets.delete(id)) process.stdout.write(encodeFrame(id, CLOSE));
  });
}

const read = createFrameReader((id, type, data) => {
  if (type === OPEN) open(id);
  else if (type === DATA) sockets.get(id)?.write(data);
  else if (type === CLOSE) {
    const socket = sockets.get(id);
    sockets.delete(id);
    socket?.destroy();
  }
});

process.stdin.on("data", read);
process.stdin.on("end", () => process.exit());
