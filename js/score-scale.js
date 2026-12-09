/**
 * Cognito relevance is stored on two scales: 0–5 and 0–100.
 * Anything above 5 is treated as a 0–100 value and mapped onto 0–5
 * so every card reads on the same scale (for example 98 and 5 both show as 5/5).
 */
export function cognitoScoreOnFive(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    if (n <= 5) return Math.round(n);
    return Math.round((Math.min(n, 100) / 100) * 5);
}

export function formatCognitoScore(raw) {
    const score = cognitoScoreOnFive(raw);
    return { score, label: `${score}/5`, hot: score >= 4 };
}
