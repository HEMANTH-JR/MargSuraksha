import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest } from '../utils/api';
import type { ModelEvaluationMetric, PredictionInputs, PredictionOutput } from '../types';

export function RiskPredictorView() {
  const [inputs, setInputs] = useState<PredictionInputs>({
    latitude: 13.0762,
    longitude: 75.448,
    weather: 'Fog',
    roadType: 'Ghat Road',
    surfaceCondition: 'Wet',
    trafficDensity: 'Moderate',
    timeOfDay: 'Night',
    dayOfWeek: 'Weekend',
    speedLimit: 50,
    roadLighting: 'Poorly Lit',
    visibilityM: 120,
    priorAccidents: 7,
    curvature: 'Hairpin Ghat',
  });

  const [result, setResult] = useState<PredictionOutput | null>(null);
  const [metrics, setMetrics] = useState<{
    selectedModelName: string;
    totalRows: number;
    datasetNote: string;
    evaluationMetrics: ModelEvaluationMetric[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{
      selectedModelName: string;
      totalRows: number;
      datasetNote: string;
      evaluationMetrics: ModelEvaluationMetric[];
    }>('/api/ml/metrics')
      .then(setMetrics)
      .catch(() => {});
  }, []);

  async function handlePredict(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ prediction: PredictionOutput }>('/api/predict', {
        method: 'POST',
        body: JSON.stringify(inputs),
      });
      setResult(res.prediction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Prediction failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 p-4 lg:p-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              Machine Learning Accident Risk & Severity Predictor
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Estimates accident risk severity using trained classification models evaluated on a
              labelled holdout test split. Predictions are statistical estimates, not guaranteed forecasts.
            </p>
          </div>
          {metrics && (
            <div className="text-xs text-slate-600 font-mono tabular-nums">
              Selected Model: <strong className="text-slate-900">{metrics.selectedModelName}</strong> ·{' '}
              {metrics.totalRows} labelled rows
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Input Form */}
          <form
            onSubmit={handlePredict}
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-4"
          >
            <h2 className="text-sm font-bold text-slate-900 pb-2 border-b border-slate-100">
              Road, Environmental & Traffic Features
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="ml-lat" className="block text-xs font-medium text-slate-700 mb-1">
                  Latitude
                </label>
                <input
                  id="ml-lat"
                  type="number"
                  step="0.0001"
                  value={inputs.latitude}
                  onChange={(e) => setInputs({ ...inputs, latitude: Number(e.target.value) })}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ml-lng" className="block text-xs font-medium text-slate-700 mb-1">
                  Longitude
                </label>
                <input
                  id="ml-lng"
                  type="number"
                  step="0.0001"
                  value={inputs.longitude}
                  onChange={(e) => setInputs({ ...inputs, longitude: Number(e.target.value) })}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label htmlFor="ml-weather" className="block text-xs font-medium text-slate-700 mb-1">
                  Weather
                </label>
                <select
                  id="ml-weather"
                  value={inputs.weather}
                  onChange={(e) =>
                    setInputs({ ...inputs, weather: e.target.value as PredictionInputs['weather'] })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Clear">Clear</option>
                  <option value="Rain">Rain</option>
                  <option value="Fog">Fog</option>
                  <option value="Storm">Storm</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="ml-road" className="block text-xs font-medium text-slate-700 mb-1">
                  Road Type
                </label>
                <select
                  id="ml-road"
                  value={inputs.roadType}
                  onChange={(e) =>
                    setInputs({ ...inputs, roadType: e.target.value as PredictionInputs['roadType'] })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Expressway">Expressway</option>
                  <option value="National Highway">National Highway</option>
                  <option value="State Highway">State Highway</option>
                  <option value="Urban Arterial">Urban Arterial</option>
                  <option value="Ghat Road">Ghat Road</option>
                </select>
              </div>

              <div>
                <label htmlFor="ml-surface" className="block text-xs font-medium text-slate-700 mb-1">
                  Surface Condition
                </label>
                <select
                  id="ml-surface"
                  value={inputs.surfaceCondition}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      surfaceCondition: e.target.value as PredictionInputs['surfaceCondition'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Dry">Dry</option>
                  <option value="Wet">Wet</option>
                  <option value="Damaged">Damaged</option>
                  <option value="Muddy">Muddy</option>
                </select>
              </div>

              <div>
                <label htmlFor="ml-curve" className="block text-xs font-medium text-slate-700 mb-1">
                  Road Geometry
                </label>
                <select
                  id="ml-curve"
                  value={inputs.curvature}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      curvature: e.target.value as PredictionInputs['curvature'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Straight">Straight</option>
                  <option value="Moderate Curve">Moderate Curve</option>
                  <option value="Sharp Curve">Sharp Curve</option>
                  <option value="Hairpin Ghat">Hairpin Ghat</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="ml-traffic" className="block text-xs font-medium text-slate-700 mb-1">
                  Traffic Density
                </label>
                <select
                  id="ml-traffic"
                  value={inputs.trafficDensity}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      trafficDensity: e.target.value as PredictionInputs['trafficDensity'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Low">Low</option>
                  <option value="Moderate">Moderate</option>
                  <option value="High">High</option>
                  <option value="Congested">Congested</option>
                </select>
              </div>

              <div>
                <label htmlFor="ml-time" className="block text-xs font-medium text-slate-700 mb-1">
                  Time of Day
                </label>
                <select
                  id="ml-time"
                  value={inputs.timeOfDay}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      timeOfDay: e.target.value as PredictionInputs['timeOfDay'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Morning">Morning</option>
                  <option value="Afternoon">Afternoon</option>
                  <option value="Evening">Evening</option>
                  <option value="Night">Night</option>
                </select>
              </div>

              <div>
                <label htmlFor="ml-lighting" className="block text-xs font-medium text-slate-700 mb-1">
                  Road Lighting
                </label>
                <select
                  id="ml-lighting"
                  value={inputs.roadLighting}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      roadLighting: e.target.value as PredictionInputs['roadLighting'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Daylight">Daylight</option>
                  <option value="Well-Lit">Well-Lit</option>
                  <option value="Poorly Lit">Poorly Lit</option>
                  <option value="Unlit">Unlit</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="ml-day" className="block text-xs font-medium text-slate-700 mb-1">
                  Day Type
                </label>
                <select
                  id="ml-day"
                  value={inputs.dayOfWeek}
                  onChange={(e) =>
                    setInputs({
                      ...inputs,
                      dayOfWeek: e.target.value as PredictionInputs['dayOfWeek'],
                    })
                  }
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Weekday">Weekday</option>
                  <option value="Weekend">Weekend</option>
                </select>
              </div>

              <div>
                <label htmlFor="ml-speed" className="block text-xs font-medium text-slate-700 mb-1">
                  Speed Limit (km/h)
                </label>
                <input
                  id="ml-speed"
                  type="number"
                  min={20}
                  max={140}
                  value={inputs.speedLimit}
                  onChange={(e) => setInputs({ ...inputs, speedLimit: Number(e.target.value) })}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="ml-vis" className="block text-xs font-medium text-slate-700 mb-1">
                  Visibility (m)
                </label>
                <input
                  id="ml-vis"
                  type="number"
                  min={20}
                  max={2000}
                  value={inputs.visibilityM}
                  onChange={(e) => setInputs({ ...inputs, visibilityM: Number(e.target.value) })}
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="ml-prior" className="block text-xs font-medium text-slate-700 mb-1">
                  Prior Accidents
                </label>
                <input
                  id="ml-prior"
                  type="number"
                  min={0}
                  max={50}
                  value={inputs.priorAccidents}
                  onChange={(e) =>
                    setInputs({ ...inputs, priorAccidents: Number(e.target.value) })
                  }
                  className="w-full px-3 py-1.5 text-sm font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 p-2 rounded">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="py-2.5 px-5 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {loading ? 'Running Model...' : 'Predict Accident Risk'}
            </button>
          </form>

          {/* Prediction Result Card */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-slate-900 pb-2 border-b border-slate-100">
              Prediction Output
            </h2>

            {!result ? (
              <div className="py-8 text-center text-sm text-slate-500 space-y-2">
                <p>Adjust road and weather inputs, then run the trained ML classifier.</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-baseline justify-between">
                  <div>
                    <div className="text-xs text-slate-500">Estimated Risk Level</div>
                    <div
                      className={`text-2xl font-bold mt-0.5 ${
                        result.riskLevel === 'HIGH'
                          ? 'text-red-700'
                          : result.riskLevel === 'MEDIUM'
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {result.riskLevel}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-slate-500">Model Confidence</div>
                    <div className="text-lg font-mono font-bold text-slate-900 tabular-nums">
                      {(result.confidence * 100).toFixed(1)}%
                    </div>
                  </div>
                </div>

                {/* Probability Bars */}
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  {(['HIGH', 'MEDIUM', 'LOW'] as const).map((cls) => {
                    const pct = Math.round((result.probabilities[cls] ?? 0) * 100);
                    const barColor =
                      cls === 'HIGH'
                        ? 'bg-red-600'
                        : cls === 'MEDIUM'
                        ? 'bg-amber-500'
                        : 'bg-emerald-600';
                    return (
                      <div key={cls} className="space-y-1">
                        <div className="flex justify-between text-xs font-mono tabular-nums">
                          <span className="text-slate-700">{cls}</span>
                          <span className="text-slate-900 font-semibold">{pct}%</span>
                        </div>
                        <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Contributing Factors */}
                <div className="pt-2 border-t border-slate-100">
                  <div className="text-xs font-semibold text-slate-900 mb-1.5">
                    Possible Contributing Factors
                  </div>
                  <ul className="space-y-1 text-xs text-slate-700 list-disc list-inside">
                    {result.contributingFactors.map((f) => (
                      <li key={f}>{f}</li>
                    ))}
                  </ul>
                </div>

                <p className="text-[11px] text-slate-500 pt-2 border-t border-slate-100">
                  Model: {result.modelUsed}. {result.datasetNote}
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Honest Model Comparison Metrics */}
        {metrics && (
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Candidate Model Evaluation (80/20 Holdout Test Split)
              </h2>
              <span className="text-xs text-slate-500">
                Synthetic academic dataset · No fabricated accuracy claims
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-4 font-medium">Model</th>
                    <th className="py-2 px-3 font-medium text-right">Accuracy</th>
                    <th className="py-2 px-3 font-medium text-right">Macro Precision</th>
                    <th className="py-2 px-3 font-medium text-right">Macro Recall</th>
                    <th className="py-2 px-3 font-medium text-right">Macro F1</th>
                    <th className="py-2 px-3 font-medium text-right">Train / Test</th>
                    <th className="py-2 pl-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.evaluationMetrics.map((m) => (
                    <tr key={m.modelName} className="hover:bg-slate-50">
                      <td className="py-2.5 pr-4 font-semibold text-slate-900">{m.modelName}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {(m.accuracy * 100).toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {(m.macroPrecision * 100).toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {(m.macroRecall * 100).toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {(m.macroF1 * 100).toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {m.trainSamples} / {m.testSamples}
                      </td>
                      <td className="py-2.5 pl-3 font-medium">
                        {m.selected ? (
                          <span className="text-emerald-700">Selected Active Model</span>
                        ) : (
                          <span className="text-slate-500">Evaluated Candidate</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
