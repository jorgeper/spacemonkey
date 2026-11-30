import { call } from "spacemonkey/web";

const albums = await call<{ title: string }[]>("album.list");
document.getElementById("albums")!.textContent = albums.map((a) => a.title).join(", ");
