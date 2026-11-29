const fs = require("fs");
function sub(p, from, to) {
  let s = fs.readFileSync(p, "utf8");
  s = s.replace(from, to);
  fs.writeFileSync(p, s, "utf8");
}
sub("package.json", /"version": "2\.0\.0"/, '"version": "2.0.1"');
sub("src-tauri/tauri.conf.json", /"version": "2\.0\.0"/, '"version": "2.0.1"');
sub("src-tauri/Cargo.toml", /version = "2\.0\.0"/, 'version = "2.0.1"');
sub(
  "src-tauri/gen/android/app/tauri.properties",
  /tauri\.android\.versionName=2\.0\.0/,
  "tauri.android.versionName=2.0.01"
);
sub(
  "src-tauri/gen/android/app/tauri.properties",
  /tauri\.android\.versionCode=2000000/,
  "tauri.android.versionCode=2000100"
);
sub(
  "src/components/SettingsDialog.tsx",
  /const \[version, setVersion\] = useState\("2\.0\.00"\);/g,
  'const [version, setVersion] = useState("2.0.01");'
);
sub(
  "src/components/SettingsDialog.tsx",
  /getVersion\(\)\.then\(setVersion\)\.catch\(\(\) => \{\}\);/g,
  'getVersion().then((v) => setVersion(v.split(".").length === 3 ? `${v.split(".")[0]}.${v.split(".")[1]}.${v.split(".")[2].padStart(2, "0")}` : v)).catch(() => {});'
);
