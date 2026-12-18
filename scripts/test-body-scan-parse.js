// Quick checks for body-scan-reader/scan-parse.js on report-like text.
// Run from the repo root:  node scripts/test-body-scan-parse.js
require('../body-scan-reader/scan-parse.js');
const P = globalThis.CCScanParse;
const LB = P.LB;
let bad = 0;
function near(name, got, want, tol) {
  const ok = got != null && Math.abs(got - want) <= (tol == null ? 0.05 : tol);
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name.padEnd(34)} got ${got == null ? '—' : +got.toFixed(3)}  want ${want}`);
}
function eq(name, got, want) {
  const ok = got === want; if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name.padEnd(34)} got ${got}  want ${want}`);
}

const inbody = `InBody570
ID 12345 Height 5ft 10.0in Age 34 Gender Male Test Date / Time 2026.03.15 07:42
Body Composition Analysis
Total Body Water (lbs) 92.4 (85.1 ~ 104.1)
Protein (lbs) 24.9 (22.7 ~ 27.8)
Minerals (lbs) 8.47 (7.89 ~ 9.63)
Body Fat Mass (lbs) 30.2 (19.6 ~ 31.3)
Weight (lbs) 156.0 (128.9 ~ 174.3)
Muscle-Fat Analysis
Weight 55 70 85 100 115 130 145 160 175 190 205 % 156.0
Skeletal Muscle Mass 70 80 90 100 110 120 130 140 150 160 170 % 70.1
Obesity Analysis
BMI 22.4
PBF Percent Body Fat 19.4
Segmental Lean Analysis
Right Arm 7.85 lb 102.3%
Left Arm 7.72 lb 100.6%
Trunk 59.1 lb 98.8%
Right Leg 18.9 lb 95.2%
Left Leg 18.7 lb 94.4%
Segmental Fat Analysis
Right Arm 1.9 lb 110.2%
Left Arm 2.0 lb 112.0%
Trunk 15.2 lb 130.5%
Right Leg 4.6 lb 98.1%
Left Leg 4.6 lb 97.8%
ECW/TBW 0.381
Basal Metabolic Rate 1,682 kcal
Visceral Fat Level 6
InBody Score 78/100`;
console.log('\nInBody');
let r = P.parse(inbody);
eq('device', r.device, 'InBody'); eq('date', r.date, '2026-03-15'); eq('sex', r.sex, 'male');
near('weight lb', r.metrics.weight * LB, 156.0);
near('body fat %', r.metrics.bodyFatPct, 19.4);
near('fat mass lb', r.metrics.fatMass * LB, 30.2);
near('SMM lb', r.metrics.smm * LB, 70.1);
near('TBW lb', r.metrics.tbw * LB, 92.4);
near('protein lb', r.metrics.protein * LB, 24.9);
near('minerals lb', r.metrics.minerals * LB, 8.47);
near('BMI', r.metrics.bmi, 22.4);
near('BMR', r.metrics.bmr, 1682);
near('visceral level', r.metrics.visceralLevel, 6);
near('ECW/TBW', r.metrics.ecwTbw, 0.381, 0.001);
near('InBody score', r.metrics.inbodyScore, 78);
near('R arm lean lb', r.regions.rightArm && r.regions.rightArm.lean * LB, 7.85);
near('R arm fat lb', r.regions.rightArm && r.regions.rightArm.fat * LB, 1.9);
near('trunk lean lb', r.regions.trunk && r.regions.trunk.lean * LB, 59.1);
near('L leg fat lb', r.regions.leftLeg && r.regions.leftLeg.fat * LB, 4.6);

const bodyspec = `BodySpec
Scan Date: November 2, 2026   Date of Birth: 04/12/1990   Sex: Female
Body Composition
Region Total Body Fat % Total Mass (lbs) Fat Tissue (lbs) Lean Tissue (lbs) BMC (lbs)
Arms 28.4% 16.2 4.6 11.0 0.6
Legs 31.0% 46.5 14.4 30.4 1.7
Trunk 26.1% 61.3 16.0 44.4 0.9
Android 29.5% 9.2 2.7 6.4 0.1
Gynoid 33.8% 22.1 7.5 14.3 0.3
Total 28.2% 135.4 38.2 92.1 5.1
Visceral Adipose Tissue (VAT) Mass 0.62 lbs Volume 18.4 in3
Resting Metabolic Rate (RMR) 1,402 kcal/day
Bone Density
Total BMD 1.182 g/cm2 T-score 0.8 Z-score 0.5
A/G Ratio 0.87
ALMI 6.9 kg/m2  FFMI 15.8 kg/m2`;
console.log('\nBodySpec');
r = P.parse(bodyspec);
eq('device', r.device, 'BodySpec'); eq('date', r.date, '2026-11-02'); eq('sex', r.sex, 'female');
near('weight lb', r.metrics.weight * LB, 135.4);
near('body fat %', r.metrics.bodyFatPct, 28.2);
near('fat mass lb', r.metrics.fatMass * LB, 38.2);
near('lean lb', r.metrics.leanMass * LB, 92.1);
near('BMC lb', r.metrics.bmc * LB, 5.1);
near('VAT lb', r.metrics.vatMass * LB, 0.62);
near('RMR', r.metrics.bmr, 1402);
near('BMD', r.metrics.bmd, 1.182, 0.001);
near('T-score', r.metrics.tScore, 0.8);
near('Z-score', r.metrics.zScore, 0.5);
near('A/G', r.metrics.agRatio, 0.87);
near('ALMI', r.metrics.almi, 6.9);
near('FFMI', r.metrics.ffmi, 15.8);
near('arms fat %', r.regions.arms && r.regions.arms.fatPct, 28.4);
near('legs lean lb', r.regions.legs && r.regions.legs.lean * LB, 30.4);
near('android fat %', r.regions.android && r.regions.android.fatPct, 29.5);

const hologic = `Hologic Horizon DXA  Scan Date: 08/21/2026
Body Composition Results
Region Fat Mass (g) Lean + BMC (g) Total Mass (g) % Fat
L Arm 1,234.5 3,456.7 4,691.2 26.3
R Arm 1,301.2 3,612.0 4,913.2 26.5
Trunk 9,876.0 28,123.4 37,999.4 26.0
L Leg 3,456.1 9,012.3 12,468.4 27.7
R Leg 3,502.0 9,140.2 12,642.2 27.7
Total 20,101.3 57,456.8 77,558.1 25.9
T-score -0.4`;
console.log('\nHologic DXA');
r = P.parse(hologic);
eq('device', r.device, 'DEXA'); eq('date', r.date, '2026-08-21');
near('weight kg', r.metrics.weight, 77.558, 0.01);
near('body fat %', r.metrics.bodyFatPct, 25.9);
near('L arm fat kg', r.regions.leftArm && r.regions.leftArm.fat, 1.2345, 0.001);
near('R leg lean kg', r.regions.rightLeg && r.regions.rightLeg.lean, 9.1402, 0.001);
near('T-score', r.metrics.tScore, -0.4);

console.log(bad ? `\n${bad} check(s) failed.` : '\nAll checks passed.');
process.exit(bad ? 1 : 0);
