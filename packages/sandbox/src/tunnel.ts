import { spawn } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { CLOSE, createFrameReader, DATA, encodeFrame, OPEN } from "./frames.ts";

export interface Tunnel {
  url: string;
  close: () => void;
}

/**
 * Opens a local port that reaches a port inside a container with no network.
 * All traffic goes through one `docker exec`, so the container stays offline.
 */
export async function openTunnel(container: string, port: number, agent: string): Promise<Tunnel> {
  const child = spawn("docker", ["exec", "--interactive", container, "node", agent, String(port)], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const sockets = new Map<number, Socket>();
  let nextId = 1;

  const server = createServer((socket) => {
    const id = nextId++;
    sockets.set(id, socket);
    child.stdin.write(encodeFrame(id, OPEN));
    socket.on("data", (data) => child.stdin.write(encodeFrame(id, DATA, data)));
    socket.on("error", () => {});
    socket.on("close", () => {
      if (sockets.delete(id)) child.stdin.write(encodeFrame(id, CLOSE));
    });
  });

  const close = () => {
    server.close();
    for (const socket of sockets.values()) socket.destroy();
    child.kill();
  };

  const read = createFrameReader((id, type, data) => {
    const socket = sockets.get(id);
    if (type === DATA) socket?.write(data);
    else if (type === CLOSE) {
      sockets.delete(id);
      socket?.end();
    }
  });
  child.stdout.on("data", (chunk: Buffer) => {
    try {
      read(chunk);
    } catch {
      close(); // The container sent something that isn't a valid frame.
    }
  });
  child.stdin.on("error", () => {});
  child.on("error", close);
  child.on("close", close);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The tunnel has no port");
  return { url: `http://127.0.0.1:${address.port}`, close };
}
