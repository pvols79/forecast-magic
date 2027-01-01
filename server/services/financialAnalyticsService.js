import { loadForecast, calculateForecast } from './forecastService.js';
import {
  fundCards, summarizeCashPosition, summarizeOpeningReconciliation, summarizeUpcomingAttention,
  summarizeSpendingTrends, summarizeUnallocatedSpending,
} from '../domain/financialAnalytics.js';
import { OperationalFundRepository } from '../repositories/operationalFundRepository.js';
import { DuplicateReviewService } from './duplicateReviewService.js';
import { LunchMoneyService } from './lunchMoneyService.js';
import { OperationalFundService } from './operationalFundService.js';

const normalizeView = view => view === 'household' ? 'household' : 'admin';

export class FinancialAnalyticsService {
  constructor({ lunchMoney, fundRepository, fundService, duplicateReviewService } = {}) {
    this.lunchMoney = lunchMoney || new LunchMoneyService();
    this.fundRepository = fundRepository || new OperationalFundRepository();
    this.fundService = fundService || new OperationalFundService(this.fundRepository, this.lunchMoney);
    this.duplicateReviewService = duplicateReviewService || new DuplicateReviewService(this.lunchMoney);
  }

  async getOverview(accountKey, anchorDate, { view = 'household' } = {}) {
    if (!accountKey) {
      const error = new Error('Account key is required.');
      error.status = 400;
      throw error;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorDate || '')) {
      const error = new Error('Anchor date must use YYYY-MM-DD.');
      error.status = 400;
      throw error;
    }

    const [input, categories] = await Promise.all([
      loadForecast(this.lunchMoney, this.fundService, accountKey, anchorDate),
      this.lunchMoney.getCategories(),
    ]);
    const { account, transactions } = input;
    const { projection, currentFunds, upcomingEvents } = calculateForecast(input);

    return {
      generatedAt: new Date().toISOString(),
      account: {
        key: account.key,
        id: account.id,
        source: account.source,
        name: account.name,
      },
      cashPosition: summarizeCashPosition(projection, anchorDate),
      openingReconciliation: summarizeOpeningReconciliation(projection),
      needsAttention: summarizeUpcomingAttention(upcomingEvents, anchorDate),
      spendingTrends: summarizeSpendingTrends(transactions, categories, accountKey, anchorDate),
      unallocatedSpending: summarizeUnallocatedSpending(
        transactions,
        categories,
        currentFunds,
        accountKey,
        anchorDate
      ),
      funds: fundCards(currentFunds, normalizeView(view)),
    };
  }

  async buildDailyHighlightReport(accountKey, anchorDate, context = {}) {
    const view = normalizeView(context.view);
    const overviewPromise = this.getOverview(accountKey, anchorDate, { view });
    const [overview, duplicateReview] = view === 'admin'
      ? await Promise.all([
        overviewPromise,
        this.duplicateReviewService.getReportingSummary(accountKey, anchorDate),
      ])
      : [await overviewPromise, null];
    const projectionHorizonDays = Math.max(0, overview.cashPosition.projectionSeries.length - 1);
    const report = {
      schemaVersion: '1.2',
      reportDate: anchorDate,
      reportContext: {
        view,
        timezone: context.timezone || 'UTC',
        currency: context.currency || 'USD',
        projectionHorizonDays,
      },
      ...overview,
    };
    if (view === 'admin') report.duplicateReview = duplicateReview;
    return report;
  }

  async getDailyHighlight(accountKey, anchorDate, context = {}) {
    return this.buildDailyHighlightReport(accountKey, anchorDate, context);
  }
}
