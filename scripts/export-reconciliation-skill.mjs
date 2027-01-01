// Emit the existing embedded instructions for review without using financial data.
import { reconciliationGuidance, skillVersion } from '../server/reconciliation/skill/guidance.js';
console.log(`---
name: forecast-magic-reconciliation
description: Reconcile bank evidence against Lunch Money only on explicit user request.
---
# Forecast Magic reconciliation · ${skillVersion}
`);
for (const [key,value] of Object.entries(reconciliationGuidance)) {
  console.log('\n## ' + key.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase()) + '\n\n' + value);
}
