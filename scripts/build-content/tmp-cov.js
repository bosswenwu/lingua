const fs = require("fs");
let total = 0, withEx = 0;
for (const lv of ["a1", "a2", "b1", "b2"]) {
  const d = JSON.parse(fs.readFileSync("D:/Users/ty00545/桌面/learn技巧/.0_manus/lingua/data/en/" + lv + ".json", "utf8"));
  for (const u of d.units) for (const ls of u.lessons) for (const v of ls.vocab) {
    total++;
    if (v.ex && v.ex.length) withEx++;
  }
}
console.log("英语例句覆盖: " + Math.round(withEx / total * 100) + "% (" + withEx + "/" + total + ")");
