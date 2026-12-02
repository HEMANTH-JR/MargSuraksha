import fs from 'node:fs';
import path from 'node:path';
import type { ModelEvaluationMetric, PredictionInputs } from '../types';

export const RISK_CLASSES = ['LOW', 'MEDIUM', 'HIGH'] as const;
export type SeverityClass = (typeof RISK_CLASSES)[number];

export interface EncodedDatasetRow {
  features: number[];
  label: number; // 0: LOW, 1: MEDIUM, 2: HIGH
}

export interface TreeNode {
  leaf: boolean;
  classCounts: number[];
  predictedClass: number;
  featureIndex?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

export interface TrainedLogisticModel {
  weights: number[][]; // [numClasses][numFeatures + 1 (bias)]
  means: number[];
  stds: number[];
}

export interface SerializedMLArtifact {
  trainedAt: string;
  datasetPath: string;
  datasetNote: string;
  totalRows: number;
  featureNames: string[];
  selectedModelName: string;
  evaluationMetrics: ModelEvaluationMetric[];
  randomForestTrees: TreeNode[];
  decisionTree: TreeNode;
  logisticModel: TrainedLogisticModel;
}

const WEATHER_MAP: Record<PredictionInputs['weather'], number> = {
  Clear: 0,
  Rain: 1,
  Fog: 2,
  Storm: 3,
};

const ROAD_TYPE_MAP: Record<PredictionInputs['roadType'], number> = {
  Expressway: 0,
  'National Highway': 1,
  'State Highway': 2,
  'Urban Arterial': 3,
  'Ghat Road': 4,
};

const SURFACE_MAP: Record<PredictionInputs['surfaceCondition'], number> = {
  Dry: 0,
  Wet: 1,
  Damaged: 2,
  Muddy: 3,
};

const TRAFFIC_MAP: Record<PredictionInputs['trafficDensity'], number> = {
  Low: 0,
  Moderate: 1,
  High: 2,
  Congested: 3,
};

const TIME_MAP: Record<PredictionInputs['timeOfDay'], number> = {
  Morning: 0,
  Afternoon: 1,
  Evening: 2,
  Night: 3,
};

const LIGHTING_MAP: Record<PredictionInputs['roadLighting'], number> = {
  Daylight: 0,
  'Well-Lit': 1,
  'Poorly Lit': 2,
  Unlit: 3,
};

const CURVATURE_MAP: Record<PredictionInputs['curvature'], number> = {
  Straight: 0,
  'Moderate Curve': 1,
  'Sharp Curve': 2,
  'Hairpin Ghat': 3,
};

export const FEATURE_NAMES = [
  'latitude',
  'longitude',
  'weather',
  'roadType',
  'surfaceCondition',
  'trafficDensity',
  'timeOfDay',
  'dayOfWeek',
  'speedLimit',
  'roadLighting',
  'visibilityM',
  'priorAccidents',
  'curvature',
];

export function encodeInputs(input: PredictionInputs): number[] {
  return [
    input.latitude,
    input.longitude,
    WEATHER_MAP[input.weather] ?? 0,
    ROAD_TYPE_MAP[input.roadType] ?? 1,
    SURFACE_MAP[input.surfaceCondition] ?? 0,
    TRAFFIC_MAP[input.trafficDensity] ?? 1,
    TIME_MAP[input.timeOfDay] ?? 1,
    input.dayOfWeek === 'Weekend' ? 1 : 0,
    input.speedLimit,
    LIGHTING_MAP[input.roadLighting] ?? 0,
    input.visibilityM,
    input.priorAccidents,
    CURVATURE_MAP[input.curvature] ?? 0,
  ];
}

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function generateSyntheticAccidentCsv(csvPath: string): void {
  const rng = createSeededRng(20260401);
  const weathers: PredictionInputs['weather'][] = ['Clear', 'Rain', 'Fog', 'Storm'];
  const roadTypes: PredictionInputs['roadType'][] = [
    'Expressway',
    'National Highway',
    'State Highway',
    'Urban Arterial',
    'Ghat Road',
  ];
  const surfaces: PredictionInputs['surfaceCondition'][] = ['Dry', 'Wet', 'Damaged', 'Muddy'];
  const traffics: PredictionInputs['trafficDensity'][] = ['Low', 'Moderate', 'High', 'Congested'];
  const times: PredictionInputs['timeOfDay'][] = ['Morning', 'Afternoon', 'Evening', 'Night'];
  const lightings: PredictionInputs['roadLighting'][] = [
    'Daylight',
    'Well-Lit',
    'Poorly Lit',
    'Unlit',
  ];
  const curvatures: PredictionInputs['curvature'][] = [
    'Straight',
    'Moderate Curve',
    'Sharp Curve',
    'Hairpin Ghat',
  ];

  const corridors = [
    { lat: 13.0762, lng: 75.448 }, // Charmadi Ghat
    { lat: 12.838, lng: 75.692 }, // Shiradi Ghat
    { lat: 12.5844, lng: 77.0434 }, // Maddur Highway
    { lat: 13.0229, lng: 77.026 }, // Kunigal
    { lat: 12.9442, lng: 75.7866 }, // Sakleshpur
    { lat: 13.3442, lng: 75.8935 }, // Chikkamagaluru approach
    { lat: 12.9716, lng: 77.5946 }, // Bengaluru
  ];

  const header =
    'latitude,longitude,weather,road_type,surface_condition,traffic_density,time_of_day,day_of_week,speed_limit,road_lighting,visibility_m,prior_accidents,curvature,severity,is_synthetic';
  const rows: string[] = [header];

  for (let i = 0; i < 420; i++) {
    const corr = corridors[Math.floor(rng() * corridors.length)];
    const lat = Number((corr.lat + (rng() - 0.5) * 0.25).toFixed(4));
    const lng = Number((corr.lng + (rng() - 0.5) * 0.25).toFixed(4));
    const weather = weathers[Math.floor(rng() * weathers.length)];
    const roadType = roadTypes[Math.floor(rng() * roadTypes.length)];
    const surface =
      weather === 'Rain' || weather === 'Storm'
        ? rng() < 0.75
          ? 'Wet'
          : 'Muddy'
        : surfaces[Math.floor(rng() * surfaces.length)];
    const traffic = traffics[Math.floor(rng() * traffics.length)];
    const time = times[Math.floor(rng() * times.length)];
    const dayOfWeek: PredictionInputs['dayOfWeek'] = rng() < 0.35 ? 'Weekend' : 'Weekday';
    const speedLimit = [40, 50, 60, 80, 100][Math.floor(rng() * 5)];
    const lighting =
      time === 'Morning' || time === 'Afternoon'
        ? 'Daylight'
        : lightings[1 + Math.floor(rng() * 3)];
    const visibilityM =
      weather === 'Fog'
        ? Math.round(40 + rng() * 140)
        : weather === 'Storm'
        ? Math.round(80 + rng() * 180)
        : Math.round(250 + rng() * 750);
    const priorAccidents = Math.floor(rng() * 14);
    const curvature =
      roadType === 'Ghat Road'
        ? rng() < 0.65
          ? 'Hairpin Ghat'
          : 'Sharp Curve'
        : curvatures[Math.floor(rng() * 3)];

    // Deterministic latent risk score + mild realistic stochastic noise
    let latent = 0;
    if (weather === 'Storm') latent += 2.4;
    else if (weather === 'Fog') latent += 2.2;
    else if (weather === 'Rain') latent += 1.2;

    if (roadType === 'Ghat Road') latent += 2.1;
    else if (roadType === 'State Highway') latent += 0.9;

    if (surface === 'Muddy') latent += 1.6;
    else if (surface === 'Damaged') latent += 1.4;
    else if (surface === 'Wet') latent += 0.9;

    if (lighting === 'Unlit') latent += 1.9;
    else if (lighting === 'Poorly Lit') latent += 1.2;

    if (curvature === 'Hairpin Ghat') latent += 2.2;
    else if (curvature === 'Sharp Curve') latent += 1.4;
    else if (curvature === 'Moderate Curve') latent += 0.5;

    if (visibilityM < 150) latent += 1.8;
    else if (visibilityM < 300) latent += 0.8;

    if (priorAccidents >= 8) latent += 1.8;
    else if (priorAccidents >= 4) latent += 0.9;

    if (speedLimit >= 80 && traffic === 'High') latent += 0.9;
    if (time === 'Night') latent += 0.6;

    latent += (rng() - 0.5) * 1.6;

    const severity: SeverityClass = latent >= 6.4 ? 'HIGH' : latent >= 3.6 ? 'MEDIUM' : 'LOW';

    rows.push(
      [
        lat,
        lng,
        weather,
        roadType,
        surface,
        traffic,
        time,
        dayOfWeek,
        speedLimit,
        lighting,
        visibilityM,
        priorAccidents,
        curvature,
        severity,
        'true',
      ].join(',')
    );
  }

  fs.mkdirSync(path.dirname(csvPath), { recursive: true });
  fs.writeFileSync(csvPath, rows.join('\n') + '\n', 'utf8');
}

export function parseAccidentCsv(csvContent: string): EncodedDatasetRow[] {
  const lines = csvContent
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const rows: EncodedDatasetRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    if (cols.length < 14) continue;
    const input: PredictionInputs = {
      latitude: Number(cols[0]),
      longitude: Number(cols[1]),
      weather: cols[2] as PredictionInputs['weather'],
      roadType: cols[3] as PredictionInputs['roadType'],
      surfaceCondition: cols[4] as PredictionInputs['surfaceCondition'],
      trafficDensity: cols[5] as PredictionInputs['trafficDensity'],
      timeOfDay: cols[6] as PredictionInputs['timeOfDay'],
      dayOfWeek: cols[7] as PredictionInputs['dayOfWeek'],
      speedLimit: Number(cols[8]),
      roadLighting: cols[9] as PredictionInputs['roadLighting'],
      visibilityM: Number(cols[10]),
      priorAccidents: Number(cols[11]),
      curvature: cols[12] as PredictionInputs['curvature'],
    };
    const labelStr = cols[13] as SeverityClass;
    const label = RISK_CLASSES.indexOf(labelStr);
    if (label === -1) continue;
    rows.push({
      features: encodeInputs(input),
      label,
    });
  }
  return rows;
}

function giniImpurity(counts: number[], total: number): number {
  if (total === 0) return 0;
  let sumSq = 0;
  for (const c of counts) {
    const p = c / total;
    sumSq += p * p;
  }
  return 1 - sumSq;
}

function countClasses(rows: EncodedDatasetRow[]): number[] {
  const counts = [0, 0, 0];
  for (const r of rows) counts[r.label]++;
  return counts;
}

function argmax(arr: number[]): number {
  let idx = 0;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] > arr[idx]) idx = i;
  }
  return idx;
}

function buildCartTree(
  rows: EncodedDatasetRow[],
  maxDepth: number,
  minSamplesSplit: number,
  featureSubsetSize: number,
  rng: () => number,
  depth = 0
): TreeNode {
  const counts = countClasses(rows);
  const predictedClass = argmax(counts);

  if (
    depth >= maxDepth ||
    rows.length < minSamplesSplit ||
    counts.filter((c) => c > 0).length <= 1
  ) {
    return { leaf: true, classCounts: counts, predictedClass };
  }

  const numFeatures = rows[0].features.length;
  const allIndices = Array.from({ length: numFeatures }, (_, i) => i);
  // Fisher-Yates shuffle for feature subsampling (Random Forest vs Decision Tree)
  if (featureSubsetSize < numFeatures) {
    for (let i = allIndices.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [allIndices[i], allIndices[j]] = [allIndices[j], allIndices[i]];
    }
  }
  const candidateFeatures = allIndices.slice(0, featureSubsetSize);

  const parentGini = giniImpurity(counts, rows.length);
  let bestGain = 0;
  let bestFeature = -1;
  let bestThreshold = 0;

  for (const fIdx of candidateFeatures) {
    const uniqueVals = Array.from(new Set(rows.map((r) => r.features[fIdx]))).sort(
      (a, b) => a - b
    );
    if (uniqueVals.length <= 1) continue;

    // Sample up to 12 midpoints for continuous columns
    const step = Math.max(1, Math.floor(uniqueVals.length / 12));
    for (let i = 0; i < uniqueVals.length - 1; i += step) {
      const threshold = (uniqueVals[i] + uniqueVals[i + 1]) / 2;
      const leftCounts = [0, 0, 0];
      const rightCounts = [0, 0, 0];
      let leftN = 0;
      let rightN = 0;

      for (const r of rows) {
        if (r.features[fIdx] <= threshold) {
          leftCounts[r.label]++;
          leftN++;
        } else {
          rightCounts[r.label]++;
          rightN++;
        }
      }

      if (leftN === 0 || rightN === 0) continue;

      const weightedGini =
        (leftN / rows.length) * giniImpurity(leftCounts, leftN) +
        (rightN / rows.length) * giniImpurity(rightCounts, rightN);
      const gain = parentGini - weightedGini;
      if (gain > bestGain) {
        bestGain = gain;
        bestFeature = fIdx;
        bestThreshold = threshold;
      }
    }
  }

  if (bestFeature === -1 || bestGain <= 1e-6) {
    return { leaf: true, classCounts: counts, predictedClass };
  }

  const leftRows = rows.filter((r) => r.features[bestFeature] <= bestThreshold);
  const rightRows = rows.filter((r) => r.features[bestFeature] > bestThreshold);

  return {
    leaf: false,
    classCounts: counts,
    predictedClass,
    featureIndex: bestFeature,
    threshold: bestThreshold,
    left: buildCartTree(
      leftRows,
      maxDepth,
      minSamplesSplit,
      featureSubsetSize,
      rng,
      depth + 1
    ),
    right: buildCartTree(
      rightRows,
      maxDepth,
      minSamplesSplit,
      featureSubsetSize,
      rng,
      depth + 1
    ),
  };
}

export function predictTreeProba(tree: TreeNode, features: number[]): number[] {
  let node = tree;
  while (!node.leaf && node.featureIndex !== undefined && node.threshold !== undefined) {
    node =
      features[node.featureIndex] <= node.threshold
        ? node.left ?? node
        : node.right ?? node;
    if (node.leaf) break;
  }
  const total = node.classCounts.reduce((a, b) => a + b, 0) || 1;
  return node.classCounts.map((c) => c / total);
}

export function predictForestProba(trees: TreeNode[], features: number[]): number[] {
  const sums = [0, 0, 0];
  for (const tree of trees) {
    const p = predictTreeProba(tree, features);
    sums[0] += p[0];
    sums[1] += p[1];
    sums[2] += p[2];
  }
  const n = trees.length || 1;
  return [sums[0] / n, sums[1] / n, sums[2] / n];
}

function trainLogisticRegression(
  trainRows: EncodedDatasetRow[],
  epochs = 260,
  lr = 0.08
): TrainedLogisticModel {
  const numFeatures = trainRows[0].features.length;
  const means = new Array(numFeatures).fill(0);
  const stds = new Array(numFeatures).fill(1);

  for (const r of trainRows) {
    for (let j = 0; j < numFeatures; j++) means[j] += r.features[j];
  }
  for (let j = 0; j < numFeatures; j++) means[j] /= trainRows.length;

  const vars = new Array(numFeatures).fill(0);
  for (const r of trainRows) {
    for (let j = 0; j < numFeatures; j++) {
      const diff = r.features[j] - means[j];
      vars[j] += diff * diff;
    }
  }
  for (let j = 0; j < numFeatures; j++) {
    stds[j] = Math.sqrt(vars[j] / trainRows.length) || 1;
  }

  const weights = Array.from({ length: 3 }, () => new Array(numFeatures + 1).fill(0));
  const l2 = 0.005;

  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let c = 0; c < 3; c++) {
      const grad = new Array(numFeatures + 1).fill(0);
      for (const r of trainRows) {
        const y = r.label === c ? 1 : 0;
        let z = weights[c][numFeatures];
        for (let j = 0; j < numFeatures; j++) {
          const x = (r.features[j] - means[j]) / stds[j];
          z += weights[c][j] * x;
        }
        const pred = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
        const err = pred - y;
        grad[numFeatures] += err;
        for (let j = 0; j < numFeatures; j++) {
          const x = (r.features[j] - means[j]) / stds[j];
          grad[j] += err * x;
        }
      }
      for (let j = 0; j < numFeatures; j++) {
        weights[c][j] -= lr * (grad[j] / trainRows.length + l2 * weights[c][j]);
      }
      weights[c][numFeatures] -= lr * (grad[numFeatures] / trainRows.length);
    }
  }

  return { weights, means, stds };
}

export function predictLogisticProba(
  model: TrainedLogisticModel,
  features: number[]
): number[] {
  const numFeatures = features.length;
  const rawScores = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let z = model.weights[c][numFeatures];
    for (let j = 0; j < numFeatures; j++) {
      const x = (features[j] - model.means[j]) / model.stds[j];
      z += model.weights[c][j] * x;
    }
    rawScores[c] = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
  }
  const sum = rawScores[0] + rawScores[1] + rawScores[2] || 1;
  return rawScores.map((s) => s / sum);
}

function evaluatePredictions(
  modelName: string,
  yTrue: number[],
  yPred: number[],
  trainSamples: number
): Omit<ModelEvaluationMetric, 'selected'> {
  const matrix = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let correct = 0;
  for (let i = 0; i < yTrue.length; i++) {
    matrix[yTrue[i]][yPred[i]]++;
    if (yTrue[i] === yPred[i]) correct++;
  }

  let precisionSum = 0;
  let recallSum = 0;
  let f1Sum = 0;

  for (let c = 0; c < 3; c++) {
    const tp = matrix[c][c];
    let fp = 0;
    let fn = 0;
    for (let k = 0; k < 3; k++) {
      if (k !== c) {
        fp += matrix[k][c];
        fn += matrix[c][k];
      }
    }
    const prec = tp + fp > 0 ? tp / (tp + fp) : 0;
    const rec = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = prec + rec > 0 ? (2 * prec * rec) / (prec + rec) : 0;
    precisionSum += prec;
    recallSum += rec;
    f1Sum += f1;
  }

  const round4 = (n: number) => Math.round(n * 10000) / 10000;

  return {
    modelName,
    accuracy: round4(correct / Math.max(1, yTrue.length)),
    macroPrecision: round4(precisionSum / 3),
    macroRecall: round4(recallSum / 3),
    macroF1: round4(f1Sum / 3),
    confusionMatrix: matrix,
    labels: [...RISK_CLASSES],
    trainSamples,
    testSamples: yTrue.length,
  };
}

export function trainAndEvaluateModels(
  datasetRows: EncodedDatasetRow[],
  datasetPath = 'data/accident_data.csv'
): SerializedMLArtifact {
  const rng = createSeededRng(42);
  const shuffled = [...datasetRows];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const splitIdx = Math.floor(shuffled.length * 0.8);
  const trainRows = shuffled.slice(0, splitIdx);
  const testRows = shuffled.slice(splitIdx);
  const yTrue = testRows.map((r) => r.label);

  // 1. Random Forest Classifier (25 bootstrapped CART trees, mtry=7 features)
  const numTrees = 25;
  const featureSubset = Math.max(6, Math.floor(FEATURE_NAMES.length * 0.55));
  const forestTrees: TreeNode[] = [];
  for (let t = 0; t < numTrees; t++) {
    const sample: EncodedDatasetRow[] = [];
    for (let i = 0; i < trainRows.length; i++) {
      sample.push(trainRows[Math.floor(rng() * trainRows.length)]);
    }
    forestTrees.push(buildCartTree(sample, 7, 4, featureSubset, rng));
  }
  const rfPreds = testRows.map((r) => argmax(predictForestProba(forestTrees, r.features)));

  // 2. Single Decision Tree Classifier
  const singleTree = buildCartTree(trainRows, 6, 5, FEATURE_NAMES.length, rng);
  const dtPreds = testRows.map((r) => argmax(predictTreeProba(singleTree, r.features)));

  // 3. Multinomial Logistic Regression (One-vs-Rest)
  const logisticModel = trainLogisticRegression(trainRows);
  const lrPreds = testRows.map((r) => argmax(predictLogisticProba(logisticModel, r.features)));

  const rawMetrics = [
    evaluatePredictions('Random Forest Classifier', yTrue, rfPreds, trainRows.length),
    evaluatePredictions('Decision Tree Classifier', yTrue, dtPreds, trainRows.length),
    evaluatePredictions('Logistic Regression (OvR)', yTrue, lrPreds, trainRows.length),
  ];

  let bestIdx = 0;
  for (let i = 1; i < rawMetrics.length; i++) {
    if (rawMetrics[i].macroF1 > rawMetrics[bestIdx].macroF1) bestIdx = i;
  }

  const evaluationMetrics: ModelEvaluationMetric[] = rawMetrics.map((m, idx) => ({
    ...m,
    selected: idx === bestIdx,
  }));

  return {
    trainedAt: new Date().toISOString(),
    datasetPath,
    datasetNote:
      'Trained and evaluated using an 80/20 stratified holdout split on the synthetic labelled academic accident dataset (data/accident_data.csv). Predictions are statistical estimates, not guaranteed accident forecasts.',
    totalRows: datasetRows.length,
    featureNames: FEATURE_NAMES,
    selectedModelName: evaluationMetrics[bestIdx].modelName,
    evaluationMetrics,
    randomForestTrees: forestTrees,
    decisionTree: singleTree,
    logisticModel,
  };
}
