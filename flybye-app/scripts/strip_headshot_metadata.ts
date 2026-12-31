/**
 * FlyBye — remove hidden metadata (GPS position, camera, date) from headshots
 * already in the public `avatars` bucket. New web uploads are clean; older
 * ones, and those from mobile builds that keep metadata, may not be.
 *
 *   export SUPABASE_URL='https://pngjuliouszzhylkimsd.supabase.co'
 *   export SUPABASE_SERVICE_ROLE_KEY='...'                  # dashboard → API
 *   npm run strip-headshots                                 # only lists them
 *   npm run strip-headshots -- --apply --backup ~/headshots-backup
 *
 * With --apply, each original is first saved in the backup folder, then
 * replaced under the same path, so profiles keep working. Files without
 * metadata aren't touched, so it can be run again at any time.
 *
 * The backup holds people's locations: keep it out of the repo, and delete it
 * once the photos have been checked. Copies cached by browsers and the CDN can
 * live on for about an hour.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const args = process.argv.slice(2);
const apply = args.includes("--apply");
const backup = args.includes("--backup") ? args[args.indexOf("--backup") + 1] : undefined;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY first.");
  process.exit(1);
}
if (apply && (!backup || backup.startsWith("--"))) {
  console.error("--apply needs --backup <folder>.");
  process.exit(1);
}

const bucket = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
}).storage.from("avatars");

/** Every file path in the bucket. Folders come back without an id. */
async function* files(folder = ""): AsyncGenerator<string> {
  const names: { name: string; id: string | null }[] = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await bucket.list(folder, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    names.push(...data);
    if (data.length < 100) break;
  }
  for (const { name, id } of names) {
    const full = folder ? `${folder}/${name}` : name;
    if (id) yield full;
    else yield* files(full);
  }
}

let checked = 0, found = 0, cleaned = 0, failed = 0;
for await (const file of files()) {
  checked++;
  try {
    const { data, error } = await bucket.download(file);
    if (error) throw error;
    const original = Buffer.from(await data.arrayBuffer());
    const meta = await sharp(original).metadata();
    if (!meta.exif && !meta.xmp && !meta.iptc) continue;
    found++;
    // The GPS block is EXIF tag 0x8825, in the file's own byte order.
    const gps = !!meta.exif && (meta.exif.includes(Buffer.from([0x88, 0x25, 0, 4])) || meta.exif.includes(Buffer.from([0x25, 0x88, 4, 0])));
    console.log(`${file}: metadata${gps ? " with GPS" : ""}`);
    if (!apply) continue;

    // Turns the pixels the way the orientation tag said, then drops every tag.
    let image = sharp(original).rotate().keepIccProfile();
    if (meta.format === "jpeg") image = image.jpeg({ quality: 92 });
    const clean = await image.toBuffer();

    const copy = path.join(backup!, file);
    await mkdir(path.dirname(copy), { recursive: true });
    await writeFile(copy, original, { flag: "wx" }).catch((e) => {
      if (e.code !== "EEXIST") throw e; // keep the first, true original
    });
    const { error: uploadError } = await bucket.update(file, clean, { contentType: `image/${meta.format}`, cacheControl: "3600" });
    if (uploadError) throw uploadError;
    cleaned++;
  } catch (e) {
    failed++;
    console.error(`${file}: FAILED, left as it was: ${(e as Error).message}`);
  }
}
console.log(`${checked} files checked, ${found} with metadata, ${cleaned} cleaned, ${failed} failed.${apply ? "" : " Nothing was changed (no --apply)."}`);
if (failed) process.exitCode = 1;
