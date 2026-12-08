import { useEffect, useState } from "react";
import { getActivePromotions, type ActivePromotion } from "../services/api/promotionService";

/**
 * Live Buy X Get Y offers for badges. One shared, briefly cached request no matter how many
 * product cards are on screen (see getActivePromotions).
 */
export function useActivePromotions(): ActivePromotion[] {
  const [offers, setOffers] = useState<ActivePromotion[]>([]);
  useEffect(() => {
    let alive = true;
    getActivePromotions().then((list) => {
      if (alive) setOffers(list);
    });
    return () => {
      alive = false;
    };
  }, []);
  return offers;
}
