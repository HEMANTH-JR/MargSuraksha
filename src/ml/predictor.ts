import fs from 'node:fs';
import path from 'node:path';
import type { PredictionInputs, PredictionOutput } from '../types';
import {
  encodeInputs,
  generateSyntheticAccidentCsv,
  parseAccidentCsv,
  predictForestProba,
  predictLogisticProba,
  predictTreeProba,
  RISK_CLASSES,
  trainAndEvaluateModels,
  type SerializedMLArtifact,
} from './trainer';

let cachedArtifact: SerializedMLArtifact | null = null;

export function ensureTrainedModel(
  csvPath = path.resolve(process.cwd(), 'data/accident_data.csv'),
  artifactPath = path.resolve(process.cwd(), 'ml/saved_model/trained_model.json')
): SerializedMLArtifact {
  if (cachedArtifact) return cachedArtifact;

  if (fs.existsSync(artifactPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as SerializedMLArtifact;
      if (parsed && parsed.randomForestTrees?.length > 0 && parsed.evaluationMetrics?.length > 0) {
        cachedArtifact = parsed;
        return parsed;
      }
    } catch {
      // Re-train cleanly if artifact is unreadable
    }
  }

  if (!fs.existsSync(csvPath)) {
    generateSyntheticAccidentCsv(csvPath);
  }

  const csvContent = fs.readFileSync(csvPath, 'utf8');
  const rows = parseAccidentCsv(csvContent);
  const artifact = trainAndEvaluateModels(rows, 'data/accident_data.csv');

  fs.mkdirSync(path.dirname(artifactPath), { recursive: true });
  fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2), 'utf8');

  cachedArtifact = artifact;
  return artifact;
}

export function extractContributingFactors(inputs: PredictionInputs): string[] {
  const factors: string[] = [];

  if (inputs.weather === 'Fog' || inputs.visibilityM < 200) {
    factors.push(`Low visibility (${inputs.visibilityM} m) under ${inputs.weather} conditions`);
  } else if (inputs.weather === 'Storm' || inputs.weather === 'Rain') {
    factors.push(`Adverse ${inputs.weather.toLowerCase()} weather increasing stopping distance`);
  }

  if (inputs.curvature === 'Hairpin Ghat' || inputs.curvature === 'Sharp Curve') {
    factors.push(`High road curvature (${inputs.curvature}) on ${inputs.roadType}`);
  }

  if (inputs.surfaceCondition === 'Wet' || inputs.surfaceCondition === 'Muddy' || inputs.surfaceCondition === 'Damaged') {
    factors.push(`${inputs.surfaceCondition} road surface reducing tire traction`);
  }

  if (inputs.roadLighting === 'Unlit' || inputs.roadLighting === 'Poorly Lit') {
    factors.push(`${inputs.roadLighting} roadway lighting during ${inputs.timeOfDay.toLowerCase()}`);
  }

  if (inputs.priorAccidents >= 5) {
    factors.push(`Elevated historical accident frequency (${inputs.priorAccidents} prior records in dataset)`);
  }

  if (inputs.speedLimit >= 80 && (inputs.trafficDensity === 'High' || inputs.trafficDensity === 'Congested')) {
    factors.push(`High speed limit (${inputs.speedLimit} km/h) combined with ${inputs.trafficDensity.toLowerCase()} traffic`);
  }

  if (factors.length === 0) {
    factors.push('Nominal weather, road geometry, and visibility conditions');
  }

  return factors;
}

export function predictAccidentRisk(inputs: PredictionInputs): PredictionOutput {
  const artifact = ensureTrainedModel();
  const features = encodeInputs(inputs);

  let probs: number[];
  if (artifact.selectedModelName === 'Decision Tree Classifier') {
    probs = predictTreeProba(artifact.decisionTree, features);
  } else if (artifact.selectedModelName === 'Logistic Regression (OvR)') {
    probs = predictLogisticProba(artifact.logisticModel, features);
  } else {
    probs = predictForestProba(artifact.randomForestTrees, features);
  }

  let bestIdx = 0;
  for (let i = 1; i < probs.length; i++) {
    if (probs[i] > probs[bestIdx]) bestIdx = i;
  }

  const roundPct = (n: number) => Math.round(n * 1000) / 1000;

  return {
    riskLevel: RISK_CLASSES[bestIdx],
    confidence: roundPct(probs[bestIdx]),
    probabilities: {
      LOW: roundPct(probs[0]),
      MEDIUM: roundPct(probs[1]),
      HIGH: roundPct(probs[2]),
    },
    contributingFactors: extractContributingFactors(inputs),
    modelUsed: artifact.selectedModelName,
    evaluationMetrics: artifact.evaluationMetrics,
    datasetNote: artifact.datasetNote,
  };
}
