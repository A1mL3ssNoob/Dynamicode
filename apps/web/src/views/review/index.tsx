import React from 'react';
import { registerView, type RegisteredView } from '../registry';
import { getReviewsNeedingYou, getVisibleReviews } from './helpers';
import { ReviewSidebar } from './ReviewSidebar';
import { ReviewMainView } from './ReviewMainView';
import { ReviewRightPanel } from './ReviewRightPanel';
import './review.css';

const reviewView: RegisteredView = {
  id: 'review',
  rail: 'review',
  title: '审查',
  render({ route, snapshot }) {
    const visible = getVisibleReviews(snapshot);
    const needing = getReviewsNeedingYou(snapshot);
    const requested = route.b ? snapshot.reviews?.[route.b] : undefined;
    const active = requested ?? needing[0] ?? visible[0];

    return {
      rail: 'review',
      list: <ReviewSidebar activePr={active?.pr ?? null} snapshot={snapshot} />,
      main: <ReviewMainView review={active} snapshot={snapshot} />,
      right: <ReviewRightPanel review={active} snapshot={snapshot} />,
    };
  },
};

registerView('review', reviewView);

export default reviewView;
