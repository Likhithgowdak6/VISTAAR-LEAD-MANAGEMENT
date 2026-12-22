"""INR subscription pricing based on the Vistaar business blueprint's direct costs."""

from dataclasses import dataclass


@dataclass(frozen=True)
class SubscriptionPricing:
    monthly_cost_paise: int
    monthly_paise: int
    yearly_paise: int
    implementation_paise: int
    # The published price is a deliberate offer below the 50% margin floor: the floor is that price.
    floor_is_offer: bool = False

    def minimum_price(self, period: str) -> int:
        """At 50% gross margin, revenue must be at least twice the direct cost - unless the price is an offer."""
        if self.floor_is_offer:
            return self.monthly_paise if period == "monthlyPaise" else self.yearly_paise
        months = 12 if period == "yearlyPaise" else 1
        return 2 * self.monthly_cost_paise * months


# THE ₹800 PRICE LIST. Basic is ₹800 a month and every plan is scaled from the old list by the same
# factor (₹4,999 -> ₹800), so Mid and Max stay 2x and 4x Basic, each yearly price keeps its old
# discount (Basic 5%, Mid and Max 10%), and each implementation fee keeps its old size relative to the
# plan. These prices sit below the 50% margin floor by decision, so each plan's floor is its own
# published price: the public page shows it and Admin -> Plans can raise it but not go lower. The
# direct-cost estimates are unchanged.
BASIC_MONTHLY_OFFER_PAISE = 80_000

SUBSCRIPTION_PRICING = {
    "basic": SubscriptionPricing(230_000, BASIC_MONTHLY_OFFER_PAISE, 912_000, 160_000, floor_is_offer=True),
    "mid": SubscriptionPricing(400_000, 160_000, 1_728_000, 320_000, floor_is_offer=True),
    "max": SubscriptionPricing(750_000, 320_000, 3_456_000, 640_000, floor_is_offer=True),
}
