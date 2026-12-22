"""INR subscription pricing based on the Vistaar business blueprint's direct costs."""

from dataclasses import dataclass


@dataclass(frozen=True)
class SubscriptionPricing:
    monthly_cost_paise: int
    monthly_paise: int
    yearly_paise: int
    implementation_paise: int
    # A deliberate exception to the margin floor for the monthly price only. None keeps the floor.
    monthly_floor_paise: int | None = None

    def minimum_price(self, period: str) -> int:
        """At 50% gross margin, revenue must be at least twice the direct cost."""
        if period == "monthlyPaise" and self.monthly_floor_paise is not None:
            return self.monthly_floor_paise
        months = 12 if period == "yearlyPaise" else 1
        return 2 * self.monthly_cost_paise * months


# BASIC MONTHLY IS THE ENTRY OFFER: ₹800 a month, below the 50% margin floor by decision. Its floor is
# exactly that price, so the public page shows it and Admin -> Plans can save it but nothing lower.
# The direct cost stays as estimated; Basic yearly, Mid and Max keep the margin floor.
BASIC_MONTHLY_OFFER_PAISE = 80_000

SUBSCRIPTION_PRICING = {
    "basic": SubscriptionPricing(230_000, BASIC_MONTHLY_OFFER_PAISE, 5_699_900, 999_900,
                                 monthly_floor_paise=BASIC_MONTHLY_OFFER_PAISE),
    "mid": SubscriptionPricing(400_000, 999_900, 10_799_900, 1_999_900),
    "max": SubscriptionPricing(750_000, 1_999_900, 21_599_900, 3_999_900),
}
