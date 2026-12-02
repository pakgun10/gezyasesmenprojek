import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootApp } from "../src/app";

// Menu Hasil Asesmen (hasil.html) — keputusan audit 2026-10-28 yang
// disetujui Pak Gun: satu payload untuk Lengkap & Ringkas; Nilai Akhir
// skala 100 dari penilai LENGKAP saja (rata-rata 4 kategori per penilai,
// lalu rata-rata antar penilai, dibulatkan); Deskripsi = kriteria
// tertinggi per kategori dari penilai lengkap.

process.env.ADMIN_PASSWORD = "test-admin-12345";

let app: Awaited<ReturnType<typeof bootApp>>;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "np-hasil-asesmen-test-"));
  app = await bootApp(dir);
});

function cookieOf(setCookie: string | null): string {
  if (!setCookie) throw new Error("tidak ada set-cookie");
  return setCookie.split(";")[0];
}

async function loginAdmin(): Promise<string> {
  const res = await app.request("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "test-admin-12345" }),
  });
  if (res.status !== 200) throw new Error("login admin gagal: " + (await res.text()));
  return cookieOf(res.headers.get("set-cookie"));
}

async function loginJuri(kode: string, pin: string): Promise<string> {
  const res = await app.request("/api/juri/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kode, pin }),
  });
  if (res.status !== 200) throw new Error("login juri gagal: " + (await res.text()));
  return cookieOf(res.headers.get("set-cookie"));
}

const json = (o: any) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(o) });
const auth = (cookie: string) => ({ cookie, "Content-Type": "application/json" });

describe("hasil asesmen", () => {
  let admin: string;
  let k81: number;
  let k82: number;
  let k71: number;
  let k91: number;
  let kp1: number;
  let kp2: number;
  let kp3: number;
  let ks1: number;
  let kp91: number;
  let fotoProjek: string;
  let fotoSenam: string;
  let katProjek: any[];
  let katSenam: any[];

  beforeAll(async () => {
    admin = await loginAdmin();
    const mkKelas = async (nama: string, tingkat: string) => {
      const r = await app.request("/api/kelas", { ...json({ nama, tingkat }), headers: auth(admin) });
      expect(r.status).toBe(200);
      return (await r.json()).id as number;
    };
    k81 = await mkKelas("8.1", "8");
    k82 = await mkKelas("8.2", "8");
    k71 = await mkKelas("7.1", "7");
    k91 = await mkKelas("9.1", "9");
    const cab = await (await app.request("/api/cabang", { headers: { cookie: admin } })).json();
    const cabangId = cab.cabang.find((c: any) => c.kode === "makanan_ringan").id;
    const mkMurid = async (kelas_id: number, nama: string, nis = "") => {
      const r = await app.request("/api/murid", { ...json({ kelas_id, nama, nis }), headers: auth(admin) });
      expect(r.status).toBe(200);
      return (await r.json()).id as number;
    };
    const andi = await mkMurid(k81, "Andi", "0132505001");
    const budi = await mkMurid(k81, "Budi", "0132505002");
    const citra = await mkMurid(k81, "Citra");
    const mkKel = async (kelas_id: number, nama_kelompok: string, muridIds: number[]) => {
      const r = await app.request("/api/kelompok", {
        ...json({ kelas_id, nama_kelompok, cabang_id: cabangId, nama_produk: "Dodol Nanas" }),
        headers: auth(admin),
      });
      expect(r.status).toBe(200);
      const id = (await r.json()).id as number;
      const s = await app.request(`/api/kelompok/${id}/siswa`, {
        ...json({ murid_ids: muridIds }),
        method: "PUT",
        headers: auth(admin),
      });
      expect(s.status).toBe(200);
      return id;
    };
    kp1 = await mkKel(k81, "Kelompok 1", [andi, budi]);
    kp2 = await mkKel(k81, "Kelompok 2", [citra]);
    const dedi = await mkMurid(k81, "Dedi", "0132505003");
    const agus = await mkMurid(k81, "Agus", "0132505004");
    kp3 = await mkKel(k81, "Kelompok 3", [dedi, agus]);
    const dewi = await mkMurid(k91, "Dewi", "0132509001");
    kp91 = await mkKel(k91, "Kelompok 1", [dewi]);
    const rs = await app.request("/api/senam/kelompok", {
      ...json({ kelas_id: k71, nama_kelompok: "Kelompok 1", judul_penampilan: "Senam Pagi" }),
      headers: auth(admin),
    });
    expect(rs.status).toBe(200);
    ks1 = (await rs.json()).id;
    const eka = await mkMurid(k71, "Eka", "0132507001");
    const as = await app.request(`/api/senam/kelompok/${ks1}/anggota`, {
      ...json({ murid_ids: [eka] }),
      method: "PUT",
      headers: auth(admin),
    });
    expect(as.status).toBe(200);

    // Tiga penilai: dua lengkap, satu sebagian (hanya kategori pertama).
    const juriCookies: Record<string, string> = {};
    for (const kode of ["HA1", "HA2", "HA3"]) {
      const r = await app.request("/api/juri", {
        ...json({ kode, nama: `Juri ${kode}`, pin: "1234" }),
        headers: auth(admin),
      });
      expect(r.status).toBe(200);
      juriCookies[kode] = await loginJuri(kode, "1234");
    }
    const kp = await app.request("/api/juri/kategori", { headers: { cookie: juriCookies.HA1 } });
    katProjek = (await kp.json()).kategori;
    const ks = await app.request("/api/senam/juri/kategori", { headers: { cookie: juriCookies.HA1 } });
    katSenam = (await ks.json()).kategori;
    const nilai = async (cookie: string, url: string, kelompok_id: number, kats: any[], idxKriteria: number) => {
      for (const kat of kats) {
        const kri = kat.kriteria[idxKriteria];
        const r = await app.request(url, {
          ...json({ kelompok_id, kategori_id: kat.id, kriteria_id: kri.id, skor: kri.skor_default }),
          headers: { cookie, "Content-Type": "application/json" },
        });
        expect(r.status).toBe(200);
      }
    };
    await nilai(juriCookies.HA1, "/api/juri/nilai", kp1, katProjek, 0);
    await nilai(juriCookies.HA2, "/api/juri/nilai", kp1, katProjek, 1);
    // kp3 hanya dinilai HA2 (tingkat menengah, kriteria[1]) — untuk uji
    // Deskripsi humanis di luar tingkat atas.
    await nilai(juriCookies.HA2, "/api/juri/nilai", kp3, katProjek, 1);
    // HA3 hanya kategori pertama
    const kat0 = katProjek[0];
    const kri0 = kat0.kriteria[0];
    const r3 = await app.request("/api/juri/nilai", {
      ...json({ kelompok_id: kp1, kategori_id: kat0.id, kriteria_id: kri0.id, skor: kri0.skor_default }),
      headers: { cookie: juriCookies.HA3, "Content-Type": "application/json" },
    });
    expect(r3.status).toBe(200);
    await nilai(juriCookies.HA1, "/api/senam/juri/nilai", ks1, katSenam, 0);

    // Satu foto projek (HA1, kp1) + satu foto senam (HA1, ks1) untuk galeri.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64"
    );
    const upFoto = async (url: string, cookie: string, kelompok_id: number, caption: string) => {
      const fd = new FormData();
      fd.set("kelompok_id", String(kelompok_id));
      fd.set("caption", caption);
      fd.set("foto", new File([png], "foto.png", { type: "image/png" }));
      const r = await app.request(url, { method: "POST", headers: { cookie }, body: fd });
      expect(r.status).toBe(200);
      return (await r.json()).filename as string;
    };
    fotoProjek = await upFoto("/api/juri/foto", juriCookies.HA1, kp1, "Es nanas");
    fotoSenam = await upFoto("/api/senam/juri/foto", juriCookies.HA1, ks1, "Formasi awal");
  });

  test("tanpa login -> 401; modul salah -> 400; kelas tak dikenal -> 404", async () => {
    expect((await app.request(`/api/hasil-asesmen?modul=projek&kelas_id=${k81}`)).status).toBe(401);
    expect((await app.request(`/api/hasil-asesmen?modul=salah&kelas_id=${k81}`, { headers: { cookie: admin } })).status).toBe(400);
    expect((await app.request("/api/hasil-asesmen?modul=projek&kelas_id=999999", { headers: { cookie: admin } })).status).toBe(404);
  });

  test("projek: nilai akhir & deskripsi hanya dari penilai lengkap; sebagian tidak ikut", async () => {
    const h = await (await app.request(`/api/hasil-asesmen?modul=projek&kelas_id=${k81}`, { headers: { cookie: admin } })).json();
    expect(h.kelas.nama).toBe("8.1");
    expect(h.kategori.length).toBe(4);
    const g1 = h.kelompok.find((k: any) => k.id === kp1);
    expect(g1.peringkat).toBe(1);
    expect(g1.jml_penilai).toBe(3);
    expect(g1.jml_penilai_lengkap).toBe(2);
    // HA1 = 95 semua, HA2 = 84 semua -> rata-rata 89.5 -> bulat 90.
    expect(g1.nilai_akhir).toBe(90);
    expect(g1.anggota.map((a: any) => a.nama)).toEqual(["Andi", "Budi"]);
    expect(g1.anggota.find((a: any) => a.nama === "Andi").nis).toBe("0132505001");
    expect(g1.cabang_nama).toBeTruthy();
    expect(g1.nama_produk).toBe("Dodol Nanas");
    // Deskripsi humanis (satu kalimat): kriteria tertinggi per kategori.
    expect(g1.deskripsi).toBe(
      "Sangat kreatif, memiliki penalaran kritis yang tinggi, sangat kompak saat membuat, dan kualitas produk yang dihasilkan sangat baik"
    );
    // Rata-rata per kategori dari penilai lengkap: (95+84)/2 = 89.5.
    for (const kat of katProjek) {
      expect(g1.rata_kategori[kat.id]).toBe(89.5);
    }
    const g2 = h.kelompok.find((k: any) => k.id === kp2);
    expect(g2.nilai_akhir).toBeNull();
    expect(g2.peringkat).toBeNull();
    expect(g2.deskripsi).toBe("Belum dinilai");
    expect(g2.anggota[0].nis).toBe("");
    // kp3: hanya HA2 (tingkat menengah) -> fragmen tingkat 1 semua.
    const g3 = h.kelompok.find((k: any) => k.id === kp3);
    expect(g3.nilai_akhir).toBe(84);
    expect(g3.deskripsi).toBe(
      "Kreatif, memiliki penalaran kritis yang baik, kompak saat membuat, dan kualitas produk yang dihasilkan baik"
    );
  });

  test("galeri foto: payload membawa daftar foto; tersaji di rute modulnya, tidak bocor ke modul lain", async () => {
    const h = await (await app.request(`/api/hasil-asesmen?modul=projek&kelas_id=${k81}`, { headers: { cookie: admin } })).json();
    const g1 = h.kelompok.find((k: any) => k.id === kp1);
    expect(g1.jml_foto).toBe(1);
    expect(g1.foto.length).toBe(1);
    expect(g1.foto[0].filename).toBe(fotoProjek);
    expect(g1.foto[0].caption).toBe("Es nanas");
    expect(g1.foto[0].juri_kode).toBe("HA1");
    // Tersaji sebagai admin lewat rute projek.
    const rp = await app.request(`/api/uploads/${fotoProjek}`, { headers: { cookie: admin } });
    expect(rp.status).toBe(200);
    expect(rp.headers.get("content-type")).toContain("image/png");
    // Foto projek TIDAK tersaji lewat rute senam.
    expect((await app.request(`/api/senam/uploads/${fotoProjek}`, { headers: { cookie: admin } })).status).toBe(404);

    const s = await (await app.request(`/api/hasil-asesmen?modul=senam&kelas_id=${k71}`, { headers: { cookie: admin } })).json();
    const g = s.kelompok.find((k: any) => k.id === ks1);
    expect(g.jml_foto).toBe(1);
    expect(g.foto[0].filename).toBe(fotoSenam);
    expect(g.foto[0].caption).toBe("Formasi awal");
    const rs = await app.request(`/api/senam/uploads/${fotoSenam}`, { headers: { cookie: admin } });
    expect(rs.status).toBe(200);
    // Foto senam TIDAK tersaji lewat rute projek.
    expect((await app.request(`/api/uploads/${fotoSenam}`, { headers: { cookie: admin } })).status).toBe(404);
  });

  test("kelas tanpa kelompok -> daftar kosong; senam memakai judul penampilan", async () => {
    const h = await (await app.request(`/api/hasil-asesmen?modul=projek&kelas_id=${k82}`, { headers: { cookie: admin } })).json();
    expect(h.kelompok).toEqual([]);
    const s = await (await app.request(`/api/hasil-asesmen?modul=senam&kelas_id=${k71}`, { headers: { cookie: admin } })).json();
    const g = s.kelompok.find((k: any) => k.id === ks1);
    expect(g.judul_penampilan).toBe("Senam Pagi");
    expect(g.anggota.map((a: any) => a.nama)).toEqual(["Eka"]);
    // Deskripsi humanis senam (tingkat atas semua).
    expect(g.deskripsi).toBe(
      "Sangat kompak dan sinkron dalam bergerak, sangat menguasai teknik gerakan, sangat kreatif dalam variasi gerakan dan formasi, dan sangat kolaboratif dalam kerja sama tim"
    );
    const mean = katSenam.reduce((a: any, k: any) => a + k.kriteria[0].skor_default, 0) / katSenam.length;
    expect(g.nilai_akhir).toBe(Math.round(mean));
  });

  test("CSV ringkas: 6 kolom, satu baris per murid, nilai akhir & deskripsi", async () => {
    const r = await app.request(`/api/hasil-asesmen/export.csv?modul=projek&kelas_id=${k81}&versi=ringkas`, { headers: { cookie: admin } });
    expect(r.status).toBe(200);
    // BOM UTF-8 dicek dari byte mentah (.text() menghapus BOM saat decode).
    const buf = new Uint8Array(await r.arrayBuffer());
    expect([buf[0], buf[1], buf[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const teks = new TextDecoder("utf-8").decode(buf);
    expect(teks).toContain("No,Nama,NIS,Kelas,Nilai Akhir,Deskripsi");
    expect(teks).toContain("Andi,0132505001,8.1,90,");
    expect(teks).toContain("Citra,,8.1,,Belum dinilai");
  });

  test("CSV lengkap: baris per penilai x kategori", async () => {
    const r = await app.request(`/api/hasil-asesmen/export.csv?modul=projek&kelas_id=${k81}&versi=lengkap`, { headers: { cookie: admin } });
    expect(r.status).toBe(200);
    const teks = await r.text();
    expect(teks).toContain("Peringkat");
    expect(teks).toContain("HA1");
    expect(teks).toContain(katProjek[0].kriteria[0].nama);
  });

  test("export Excel per jenjang: berkas .xlsx valid, isi terpisah per jenjang, urut seperti Daftar Murid, ada kolom Kriteria", async () => {
    expect(kp91).toBeGreaterThan(0);
    expect((await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=8")).status).toBe(401);
    expect((await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=5", { headers: { cookie: admin } })).status).toBe(400);
    expect((await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=x", { headers: { cookie: admin } })).status).toBe(400);

    const b8 = await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=8", { headers: { cookie: admin } });
    expect(b8.status).toBe(200);
    // Unduhan tidak boleh di-cache (pernah tertukar dengan berkas lama).
    expect(b8.headers.get("cache-control")).toBe("no-store");
    expect(b8.headers.get("content-type")).toContain("spreadsheetml");
    expect(b8.headers.get("content-disposition")).toContain("hasil-asesmen-kelas-8.xlsx");
    const buf8 = new Uint8Array(await b8.arrayBuffer());
    // Magic bytes ZIP (entri stored, jadi string XML terbaca langsung).
    expect([buf8[0], buf8[1], buf8[2], buf8[3]]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    const teks8 = new TextDecoder("utf-8").decode(buf8);
    expect(teks8).toContain("Ringkas");
    expect(teks8).toContain("Lengkap");
    expect(teks8).toContain("Andi");
    expect(teks8).toContain("Dodol Nanas");
    expect(teks8).toContain("Nilai Akhir");
    expect(teks8).toContain("Kriteria");
    // Nilai Akhir angka murni (sel <v>90</v>); Kriteria tanpa * juga:
    // kp1 nilai 90 -> "Mahir", kp3 nilai 84 -> "Cakap".
    expect(teks8).toContain("<v>90</v>");
    expect(teks8).toContain("Mahir");
    expect(teks8).toContain("Cakap");
    expect(teks8).not.toContain("90 *");
    expect(teks8).not.toContain("Mahir *");
    expect(teks8).not.toContain("Cakap *");
    expect(teks8).not.toContain("Kriteria bertanda");
    // Urutan seperti Daftar Murid (kelas, nama): Agus (kp3) sebelum Andi
    // (kp1), dan Dedi (kp3) sesudah Citra (kp2) — bukan urutan kelompok.
    expect(teks8.indexOf("Agus")).toBeGreaterThan(-1);
    expect(teks8.indexOf("Agus")).toBeLessThan(teks8.indexOf("Andi"));
    expect(teks8.indexOf("Citra")).toBeLessThan(teks8.indexOf("Dedi"));
    // Tidak bocor ke jenjang lain.
    expect(teks8).not.toContain("Eka");
    expect(teks8).not.toContain("Dewi");

    const b7 = await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=7", { headers: { cookie: admin } });
    expect(b7.status).toBe(200);
    const teks7 = new TextDecoder("utf-8").decode(new Uint8Array(await b7.arrayBuffer()));
    expect(teks7).toContain("Eka");
    expect(teks7).toContain("Senam Pagi");
    expect(teks7).not.toContain("Andi");

    const b9 = await app.request("/api/hasil-asesmen/export-jenjang.xlsx?jenjang=9", { headers: { cookie: admin } });
    expect(b9.status).toBe(200);
    const teks9 = new TextDecoder("utf-8").decode(new Uint8Array(await b9.arrayBuffer()));
    expect(teks9).toContain("Dewi");
    expect(teks9).toContain("Belum dinilai");
    expect(teks9).not.toContain("Andi");
  });

  test("unduhan hasil: fetch memakai cache-buster + no-store", async () => {
    const js = await Bun.file(new URL("../public/js/hasil.js", import.meta.url)).text();
    // Tiap unduhan memakai URL unik (&_=Date.now()) agar tidak kena cache
    // perantara (Cloudflare pernah menyajikan salinan lama, Des 2026).
    const pemakaian = js.split('"&_=" + Date.now()').length - 1;
    expect(pemakaian).toBe(2); // Excel per jenjang + CSV
    expect(js).toContain('cache: "no-store"');
  });
});
