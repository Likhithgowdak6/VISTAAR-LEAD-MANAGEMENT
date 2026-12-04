"""INR subscription pricing based on the Vistaar business blueprint's direct costs."""

from dataclasses import dataclass


@dataclass(frozen=True)
class SubscriptionPricing:
    monthly_cost_paise: int
    monthly_paise: int
    yearly_paise: int
    implementation_paise: int

    def minimum_price(self, period: str) -> int:
        """At 50% gross margin, revenue must be at least twice the direct cost."""
        months = 12 if period == "yearlyPaise" else 1
        return 2 * self.monthly_cost_paise * months


SUBSCRIPTION_PRICING = {
    "basic": SubscriptionPricing(230_000, 499_900, 5_699_900, 999_900),
    "mid": SubscriptionPricing(400_000, 999_900, 10_799_900, 1_999_900),
    "max": SubscriptionPricing(750_000, 1_999_900, 21_599_900, 3_999_900),
}
