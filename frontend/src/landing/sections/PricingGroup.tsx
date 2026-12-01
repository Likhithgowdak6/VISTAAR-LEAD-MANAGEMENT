/** Plans, the builder, the finder and the time-saved estimate: one lazily loaded chunk. */
import Builder from './Builder';
import { Finder, Roi } from './FinderRoi';
import Pricing from './Pricing';

export default function PricingGroup() {
  return (
    <>
      {/* The paper sheet slides over the dark page: pricing is for reading carefully. */}
      <div className="vl-paper relative z-[1] overflow-clip rounded-[2.5rem] sm:rounded-[3.5rem]">
        <Pricing />
        <Builder />
        <Finder />
      </div>
      <Roi />
    </>
  );
}
