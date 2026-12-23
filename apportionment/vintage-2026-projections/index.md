---
layout: page
title: "New Census Data Suggest Big Shifts in Representation"
description: "A projection of the 2030 House apportionment from the Census Bureau's Vintage 2026 state population estimates, and what it means for the Electoral College."
permalink: /apportionment/vintage-2026-projections/
breadcrumb: "Vintage 2026 projections"
---

<!-- Below 1024px the seat maps switch to their tall east/west versions,
     which are capped at 400px wide. -->
<style>
article.page table { border-collapse: collapse; font-variant-numeric: tabular-nums; margin: 1.5em 0 0; }
article.page th, article.page td { padding: 6px 0 6px 1.4em; }
article.page th:first-child, article.page td:first-child { padding-left: 0; }
article.page th:first-child { text-align: left; }
article.page thead th { vertical-align: bottom; line-height: 1.25; border-bottom: 1px solid rgba(128,128,128,.45); }
article.page p.table-note { margin-top: .6em; }
@media (max-width: 1024px) {
  img.carto { max-width: 400px; display: block; margin: 0 auto; }
}
@media (max-width: 600px) {
  article.page table { font-size: 13px; }
  article.page th, article.page td { padding: 5px 3px 5px 8px; }
  article.page th:first-child, article.page td:first-child { padding-left: 0; }
  article.page th { font-size: 12px; white-space: normal; vertical-align: bottom; }
}
article.page tr.cut td { border-bottom: 2px solid currentColor; }
</style>
<script>
// Thicker rule under seat 435 in the bubble table.
document.addEventListener("DOMContentLoaded", function () {
  document.querySelectorAll("article.page td:first-child").forEach(function (td) {
    if (td.textContent.trim() === "435") td.parentElement.classList.add("cut");
  });
});
</script>

<p class="byline" style="margin:-.5em 0 1.25em;font:14px/1.5 Inter,system-ui,sans-serif;opacity:.75">By Jonathan Cervas · <time datetime="2026-12-17T08:42-05:00">December 17, 2026, 8:42 a.m. ET</time> · Updated <time datetime="2026-12-20T23:37-05:00">December 20, 2026, 11:37 p.m. ET</time></p>

<div class="dev-note" style="margin:0 0 1.5em;padding:.75em 1em;border-left:4px solid #b3261e;background:rgba(179,38,30,.06);font:15px/1.5 Inter,system-ui,sans-serif">
<span style="display:inline-block;margin:0 .5em .25em 0;padding:.15em .6em;border-radius:4px;background:#b3261e;color:#fff;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase">Developing story</span>
This story has not yet been published. If you'd like to run it in your publication, please contact Jonathan Cervas at <a href="mailto:cervas@cmu.edu">cervas@cmu.edu</a>.
</div>

On December 17, the Census Bureau released its [Vintage 2026 population
estimates](https://www2.census.gov/programs-surveys/popest/datasets/2020-2026/state/totals/), the sixth annual update since the 2020 Census. With the next
census a little over three years away, the trends are now established enough to give a reasonably
clear picture of what the 2030 apportionment of the House of
Representatives, and so the Electoral College for the 2032, 2036 and 2040
presidential elections, is likely to look like.

The short version: the shift of political power from the Northeast, Midwest
and California toward the South and Mountain West is continuing, and if
anything it is accelerating. Twelve seats are on track to change states, and
ten of the twelve losses come from states Kamala Harris carried in 2024.

The map below draws each state in proportion to its seats rather than
its land area, so every seat gets the same space. Each cell is one seat, and
the shaded cells are the seats that move: Texas adds four, Florida three, and
California gives up four of its 52.

<picture>
  <source media="(max-width: 1024px)" srcset="seat-cartogram-split.svg">
  <img class="carto" src="seat-cartogram.svg" alt="Map of the projected 2030 House, with the seats gained and lost shaded" style="width:100%;height:auto">
</picture>

<p class="table-note" style="font-size:.82em;line-height:1.5;opacity:.68">Source: U.S. Census Bureau, Population Estimates Program, Vintage 2026 (Projection calculated by Jonathan Cervas).</p>

## The numbers

The 50 states had an estimated 341.6 million residents on July 1, 2026, up
3.3% from the April 2020 estimates base. National growth slowed sharply in the
past year: the country added about 508,000 people, the smallest annual
increase of the decade so far. The Census Bureau estimates that net
international migration (immigrants arriving minus people leaving) was slightly
negative, about −28,000, in the year ending July 1, 2026, down from +2.7
million in the year ending July 2024 and +1.3 million in the year ending July
2025. Growth since 2020 has been uneven.
Idaho (+11.9%), South Carolina (+10.1%), Florida (+9.9%), Texas (+9.5%) and
Utah (+9.0%) grew fastest in percentage terms, while Texas (+2.78 million) and
Florida (+2.13 million) added the most people, followed by North Carolina
(+849,000) and Georgia (+641,000). Nine states had fewer residents than in
2020: California (−366,000), New York (−304,000), Illinois (−160,000),
Louisiana, West Virginia, Hawaii, Mississippi, New Mexico and Vermont.
Every Census Bureau estimate since 2020, for the nation, each state and each
county, is on my [population estimates dashboard](https://jonathancervas.com/resources/population/),
along with each vintage's path to the 2030 census.

Apportionment, however, depends on relative rather than absolute growth. A
state can grow and still lose a seat if others grow faster. To project to
April 1, 2030, I fit a straight-line trend to each state's population over
time, using every estimate since the 2020 Census and giving the most recent
years the most weight, and extend that line to census day. I then apply the Huntington–Hill method the Census Bureau uses to divide
the 435 seats.[^1]

| State | 2020<br>seats | Change<br>now | Proj. change<br>by 2030 | Proj. pop.<br>2030 | Proj. growth<br>2020⁠–⁠30 |
|---|---:|---:|---:|---:|---:|
| Texas | 38 | +2 | +4 | 33.9M | +16.2% |
| Florida | 28 | +2 | +3 | 25.2M | +17.0% |
| Arizona | 9 | +1 | +1 | 8.0M | +11.2% |
| Idaho | 2 | +1 | +1 | 2.2M | +18.7% |
| Utah | 4 | +1 | +1 | 3.8M | +14.8% |
| Georgia | 14 | — | +1 | 11.8M | +10.2% |
| North Carolina | 14 | — | +1 | 11.9M | +13.6% |
| Pennsylvania | 17 | — | −1 | 13.1M | +0.7% |
| Wisconsin | 8 | — | −1 | 6.0M | +2.5% |
| Illinois | 17 | −1 | −1 | 12.6M | −1.5% |
| Minnesota | 8 | −1 | −1 | 5.9M | +4.0% |
| Oregon | 6 | −1 | −1 | 4.3M | +1.2% |
| Rhode Island | 2 | −1 | −1 | 1.1M | +3.3% |
| New York | 26 | −1 | −2 | 19.9M | −1.5% |
| California | 52 | −2 | −4 | 39.2M | −1.0% |
| *All 50 states* | *435* | | | *350.3M* | *+5.8%* |

<p class="table-note" style="font-size:.82em;line-height:1.5;opacity:.68">“Change now” is the seat change if the House were apportioned on the July
2026 estimates. Projected population is the apportionment population on
April 1, 2030, including each state's 2020 overseas count. Projected growth is
the change over the whole decade, from the April 2020 estimates base
to April 2030, so it is roughly double the growth through July 2026 given
above. Source: U.S. Census Bureau, Population Estimates Program, Vintage 2026 (Projection calculated by Jonathan Cervas).</p>

Texas gains four seats, reaching 42, and Florida gains three, reaching 31.
Arizona, Georgia, Idaho, North Carolina and Utah each gain one. California loses four seats, the largest loss in its
history, and would be the second decade in a row it has lost representation, after losing
its first-ever seat in 2020. New York loses two. Illinois, Minnesota, Oregon,
Pennsylvania, Rhode Island and Wisconsin each lose one. Rhode Island
would be left with a single seat.

How much has a year of data changed the picture? Running the same projection on
last year's estimates (Vintage 2025) moves two seats differently. New York's
projected loss grows from one seat to two, and Michigan now keeps the 13th
seat that projection took from it. The bigger change is in the totals. With
immigration falling to roughly zero, the projected 2030 population of the 50
states is about 1.7 million lower than it was a year ago. Texas's projection
fell by about 330,000, Florida's by 218,000, California's by 159,000 and New
York's by 102,000. Because the drop was spread across the fast-growing and
slow-growing states alike, it changed only the closest seats. Michigan's own
projection barely moved (about 10,000 lower), but because nearly every other
state's fell further, that was enough for it to keep its 13th seat.

![Projected population growth from 2020 to 2030 for the states that gain or lose seats and those next to the cutoff, from last year's estimates and this year's](vintage-change.svg)

<p class="table-note" style="font-size:.82em;line-height:1.5;opacity:.68">Source: U.S. Census Bureau, Population Estimates Program, Vintages 2025 and 2026 (Projections calculated by Jonathan Cervas).</p>

### Seats on the bubble

Rounding rules matter. Because seats come in whole numbers, the last few
seats are often decided by small margins. In 2020, New York missed keeping
a seat by 89 people. That margin was small enough that, as Bernie Grofman
and I showed, New York would have kept the seat if not for its
disproportionate share of COVID-19 deaths before Census Day, which made it
the only state whose seat count the pandemic changed.[^2] Under the projection, the 435th seat goes to
Michigan, which keeps its 13th seat with about 34,000 people to spare. The
first state left out is New York, which would need roughly 66,000 more residents
to keep its 25th seat. Close behind are Rhode Island, about 19,000 short of
keeping its second seat; Georgia, which wins its 15th by about 47,000;
Illinois, which keeps its 16th by about 51,000; Wisconsin, which would need
about 55,000 more to keep its 8th; and Tennessee, about 61,000 short of a 10th
seat. With three and a half years of growth still to
come, and with immigration policy changing faster than at any time in
recent memory, the states in this range should be considered toss-ups.

| Seat # | State | Its seat | Margin (people) |
|---:|---|---:|---:|
| 431 | North Carolina | 15 | keeps unless 100,163 fewer |
| 432 | Texas | 42 | keeps unless 198,207 fewer |
| 433 | Illinois | 16 | keeps unless 51,226 fewer |
| 434 | Georgia | 15 | keeps unless 46,644 fewer |
| 435 | Michigan | 13 | keeps unless 33,642 fewer |
| 436 | New York | 25 | needs 65,977 more |
| 437 | Tennessee | 10 | needs 61,218 more |
| 438 | California | 49 | needs 322,885 more |
| 439 | Wisconsin | 8 | needs 54,912 more |
| 440 | Rhode Island | 2 | needs 18,541 more |

Two caveats apply. First, the annual estimates count residents only, but
the official apportionment count also includes overseas federal employees
and their dependents (348,698 people in the 50 states in 2020). I add each
state's 2020 overseas count to every year's estimate and hold it constant.
That number will change by 2030, and at the margin it can decide a seat.
Second, the estimates rely heavily on net international migration,
which has swung sharply since 2022 and is the component most likely to be
revised. A sustained drop in immigration slows growth most in states with
large immigrant populations, including California, New York, New Jersey and
Florida, as well as Texas. Any proposal to exclude noncitizens or
undocumented immigrants from the apportionment base would shift the
results further. The Census Bureau has proposed counting only citizens and
green-card holders, which I estimate would move three seats among six
states, with Texas among those that lose. (See [my analysis of that
proposal](https://jonathancervas.com/maps/citizen-apportionment/) and my
earlier work on [excluding undocumented immigrants from
apportionment](/publications/excluding-undocumented-apportionment/).)

## The long view: seventy years of regional shift

In 1960, the Northeast and Midwest held a majority of the House on their
own: 233 of 435 seats. By 2030 they are projected to hold 160 (36.8%), their
lowest share ever in a 435-seat House. The South and West go from 202 seats
to a projected 275.

That shift is one of the steadiest trends in American politics. Since the House was fixed at 435 seats, every reapportionment has been a
zero-sum transfer between states. Since 1960, the first census with fifty
states, the Northeast and Midwest have lost seats at every reapportionment,
and the South and West have gained seats at every one.

<table>
<thead><tr><th>Census</th><th style="text-align: right;">Northeast</th><th style="text-align: right;">Midwest</th><th style="text-align: right;">South</th><th style="text-align: right; padding-right: .9em;">West</th><th style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">NE&nbsp;+&nbsp;MW</th><th style="text-align: right;">S&nbsp;+&nbsp;W</th></tr></thead>
<tbody>
<tr><td>1960</td><td style="text-align: right;">108</td><td style="text-align: right;">125</td><td style="text-align: right;">133</td><td style="text-align: right; padding-right: .9em;">69</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">233</td><td style="text-align: right;">202</td></tr>
<tr><td>1970</td><td style="text-align: right;">104</td><td style="text-align: right;">121</td><td style="text-align: right;">134</td><td style="text-align: right; padding-right: .9em;">76</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">225</td><td style="text-align: right;">210</td></tr>
<tr><td>1980</td><td style="text-align: right;">95</td><td style="text-align: right;">113</td><td style="text-align: right;">142</td><td style="text-align: right; padding-right: .9em;">85</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">208</td><td style="text-align: right;">227</td></tr>
<tr><td>1990</td><td style="text-align: right;">88</td><td style="text-align: right;">105</td><td style="text-align: right;">149</td><td style="text-align: right; padding-right: .9em;">93</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">193</td><td style="text-align: right;">242</td></tr>
<tr><td>2000</td><td style="text-align: right;">83</td><td style="text-align: right;">100</td><td style="text-align: right;">154</td><td style="text-align: right; padding-right: .9em;">98</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">183</td><td style="text-align: right;">252</td></tr>
<tr><td>2010</td><td style="text-align: right;">78</td><td style="text-align: right;">94</td><td style="text-align: right;">161</td><td style="text-align: right; padding-right: .9em;">102</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">172</td><td style="text-align: right;">263</td></tr>
<tr><td>2020</td><td style="text-align: right;">76</td><td style="text-align: right;">91</td><td style="text-align: right;">164</td><td style="text-align: right; padding-right: .9em;">104</td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;">167</td><td style="text-align: right;">268</td></tr>
<tr><td><strong>2030 (proj.)</strong></td><td style="text-align: right;"><strong>72</strong></td><td style="text-align: right;"><strong>88</strong></td><td style="text-align: right;"><strong>173</strong></td><td style="text-align: right; padding-right: .9em;"><strong>102</strong></td><td style="text-align: right; border-left: 2px solid currentColor; padding-left: .9em;"><strong>160</strong></td><td style="text-align: right;"><strong>275</strong></td></tr>
</tbody>
</table>

<p class="table-note" style="font-size:.82em;line-height:1.5;opacity:.68">Seats by Census region. Sources: 1960–2020, U.S. Census Bureau, apportionment results;
2030, U.S. Census Bureau, Population Estimates Program, Vintage 2026 (Projection calculated by Jonathan Cervas).</p>

![House seats by Census region, 1960–2030 (projected)](seats-by-region.svg)

Three features of this record frame the 2030 projection.

**It only moves one direction.** Between 1960 and 2020, 75 seats changed
states, more than one in six seats in the House. Almost every state moved in only one
direction over those six decades. No single reapportionment looked dramatic:
the largest moved fewer than 20 seats. Taken together, they reshaped
the House: the Northeast and Midwest's 233 seats in 1960 had fallen to 167,
or 38%, by 2020, before the projected drop to 160.

**The Northeast has never stopped declining.** Its share of the national
population has fallen at every census since 1910. New York alone has lost 15 seats since 1960, from 41 to 26. 
It is projected to lose two more.

**What's new in the 2030s is the West.** For six decades the West gained
seats alongside the South. California lost
its first-ever seat in 2020, and is projected to lose four more. Oregon,
which gained a seat in 2020, gives one back. For the first time since at
least 1910, the West as a whole is projected to *lose* seats, falling from 104 to 102. Gains
in Arizona, Idaho and Utah are not enough to offset California. The South, led by Texas, Florida, North Carolina
and Georgia, is now the main destination for reapportioned seats. Under the
projection, the South gains nine seats and holds 173, or 39.8% of the House, compared with
133 (31%) in 1960. It is the only region that gains.

This matters for the partisan story below. Earlier shifts moved seats out
of the Northeast and Midwest and spread them across the South and West, into
states such as California, Arizona, Nevada and Colorado that became Democratic
strongholds or battlegrounds. The 2030 shift is more concentrated.
California's decline means the West no longer offsets the movement toward
Texas and Florida.

The map below carries the record forward to the 2030 projection, drawn the
same way as the map above. Over those seventy years, Florida and Texas each gain
19 seats, and New York loses 17.

<picture>
  <source media="(max-width: 1024px)" srcset="seat-cartogram-1960-2030-split.svg">
  <img class="carto" src="seat-cartogram-1960-2030.svg" alt="Map of the projected 2030 House, with the seats gained and lost since the 1960 apportionment shaded" style="width:100%;height:auto">
</picture>

*Each cell is one seat. Teal cells are seats gained and orange cells seats lost
between the 1960 apportionment and the 2030 projection; a losing state is drawn
with its 1960 seats. 82 seats change states. More on the 1960–2020 shifts in
[Regional Population Shift and House Seats, 1960–2020](https://jonathancervas.com/maps/regional-shifts/).*

<p class="table-note" style="font-size:.82em;line-height:1.5;opacity:.68">Sources: U.S. Census Bureau, 1960 apportionment results; U.S. Census Bureau, Population Estimates Program, Vintage 2026 (Projection calculated by Jonathan Cervas).</p>

## What it means for the Electoral College

Each state's electoral votes equal its House seats plus two, so every seat
that moves also moves one electoral vote. The new numbers would first apply
in the 2032 presidential election.

The simplest way to measure the partisan consequences is to hold the 2024
map fixed and apply the new allocation. In 2024, Donald Trump won 312
electoral votes to Kamala Harris's 226. Under the projected 2030
apportionment, the same states would give Trump 322 and Harris 216,
a net swing of 10 electoral votes toward the Republican coalition,
before a single voter changes their mind.

| Scenario | Trump 2024 states | Harris 2024 states | Blue wall (Harris + MI/PA/WI + NE-2) |
|---|---:|---:|---:|
| 2024 actual (2020 apportionment) | 312 | 226 | 270 |
| If apportioned today (V2026) | 319 | 219 | 263 |
| 2030 projection | 322 | 216 | 258 |

The bigger story concerns the Democrats' most reliable path to 270. In 2024,
the "blue wall" (every Harris state plus Michigan, Pennsylvania, Wisconsin
and Nebraska's 2nd District) was worth exactly 270 electoral votes, the bare
minimum. Under the projection it is worth 258, twelve short. **For the first time
in decades, a Democrat could sweep the industrial Midwest and still lose.** A
Democratic path to 270 in 2032 would require winning Arizona, Georgia or
North Carolina in addition to the Rust Belt. Arizona's projected 12 electoral
votes would bring the total to exactly 270, and Georgia's or North Carolina's
17 to 275. Nevada's 6 would not be enough on its own.

### Texas: the biggest winner, and now a battleground?

The fixed-2024-map exercise assumes the states gaining seats stay
Republican. The November 2026 midterms challenge that assumption most directly
in the state that matters most. Democrats won both
top races in Texas: James Talarico defeated Ken Paxton for the U.S. Senate
by about 12 points, the first Democratic Senate win in Texas since 1988, and
Gina Hinojosa defeated Gov. Greg Abbott by about 7 points, the first
Democratic governor since Ann Richards. Democrats also won the Texas House,
as part of a national wave that gave them both chambers of Congress.

Texas is the single largest beneficiary of reapportionment. It has 40 electoral
votes now and is projected to have 44 after 2030. If Texas is genuinely
competitive, the partisan meaning of the Sun Belt shift changes. Consider
the two changes separately and then together. Reapportionment alone costs
the 2024 Harris states 10 electoral votes, from 226 to 216. Adding Texas
under the current apportionment would bring them to 266. With both, the
Harris states plus Texas total 260: reapportionment now costs that coalition
only 6 votes, because Texas's four new votes come with it. That is 10 short
of 270, compared with 258 for the blue wall. Adding Michigan to Texas would
be enough: 275. The same migration that weakens the blue wall would give
Democrats a new path to 270 that runs through Texas.

Caution is warranted. A midterm wave against the incumbent president's party is not a
presidential baseline. Paxton was an unusually weak nominee, and
Democrats have come close in Texas before without winning: Beto O'Rourke lost
the 2018 Senate race by 2.6 points, and Trump carried the state by 5.6 in 2020 and
by nearly 14 in 2024. Turnout and the electorate are different in
presidential years. Still, the lesson for apportionment is clear:
**seats follow people, and the people who move may not share the politics
of the state they move to.**
Texas's growth is concentrated in Houston, Dallas–Fort Worth, Austin and San
Antonio, the places where the 2026 Democratic margins were built.
Reapportionment determines how much Texas is worth. Whether those votes are
Republican is now an open question.

### A thought experiment: the Senate's Electoral College

One more way to read the map is to allocate each state's electoral votes by its
Senate delegation instead of a presidential result. States with two
Democratic senators go to the Democrats, states with two Republicans go to
the Republicans, and the ten states with split delegations (Alaska, Iowa,
Kansas, Mississippi, North Carolina, Ohio, Pennsylvania, South Carolina,
Texas and Wisconsin) are divided evenly. The District of Columbia, which has
no senators, is counted Democratic. Senate delegations are a lagging,
staggered measure of partisanship: every senator was elected in one of the last three
cycles, with incumbency built in. That makes them a useful check on
a single presidential year.

| Scenario | Both senators D (+DC) | Both R | Split states | D (splits halved) | R (splits halved) |
|---|---:|---:|---:|---:|---:|
| 2020 apportionment | 274 | 132 | 132 | 340 | 198 |
| If apportioned today (V2026) | 268 | 136 | 134 | 335 | 203 |
| 2030 projection | 266 | 137 | 135 | 333.5 | 204.5 |

The results show something the presidential map hides. Even before
2026, when Republicans held the Senate 53–47, the states with two
Democratic senators plus D.C. added up to exactly 270 electoral votes. The Senate's
small-state bias gave Republicans the chamber, but Democratic senators
represented the larger states. After the 2026 elections, with Democrats
holding 56 seats, states with two Democratic senators total 274 electoral votes
under the current apportionment, but only 266 under the 2030 projection, falling below
270. When the split states are divided, the total is 333.5 to 204.5, down from
340 to 198. Reapportionment cuts the Democratic Senate map by roughly
seven electoral votes.

Texas shows the tension clearly. Under this approach, the state that gains the
most seats in 2030 contributes 22 of its projected 44 electoral votes to each side,
because the new seats come from population growth that is now electing
Democrats statewide. Reapportionment moves electoral votes toward the
Sun Belt, but the 2026 Senate map suggests those votes are no longer
reliably Republican.

Three points help put this in context:

1. **The coalitions are not fixed.** The states gaining population are not
   uniformly Republican. Arizona, Georgia and North Carolina are
   competitive, and, after 2026, perhaps Texas as well.
   Migration changes the composition of the electorate in gaining states as
   well as their size. Holding the 2024 map fixed measures where the seats
   go, not how the next election will turn out.
2. **Apportionment and Electoral College bias interact.**
   Apportionment shifts which states matter. The Electoral College's
   partisan bias depends on how the tipping-point state votes relative to the
   nation. Moving seats from safe blue California to a safe red Texas leaves
   the tipping point where it is but raises the bar Democrats must clear in
   their remaining battlegrounds. If Texas becomes competitive, though, those
   seats land in a swing state. With 44 electoral votes, Texas could become the
   tipping point itself, and the bias would then turn on how Texas votes
   relative to the nation.
3. **The House follows the same pattern, mediated by redistricting.** Florida's
   new seats will be drawn by a Republican legislature, and the losses in
   California, New York and Illinois will be absorbed by maps drawn by
   commissions or Democratic legislatures. Texas, the largest gainer, is the
   big change. After 2026 it has divided government for the first time in more
   than two decades: a Democratic governor and Texas House, and a Republican
   state Senate. Unless one party wins all three in 2030, Texas's 42 seats will
   be drawn by a negotiated map or, failing agreement, by a court, rather than
   by a Republican trifecta as in 2011 and 2021. The mid-decade redistricting
   wars of 2025–26 suggest that every party will treat each new seat as an
   opportunity.

## Bottom line

With four years of data left before the 2030 Census, the direction is clear,
and only the exact margins remain uncertain. The Census Bureau's 2026
estimates point to 12 seats changing hands, a net 10-electoral-vote
shift toward states Trump won in 2024, and a blue wall that is no longer
enough on its own.

*Projections are extrapolations, not forecasts. Comments and corrections are
welcome.*

[^1]: For each state I fit a weighted least-squares linear regression to eight observations: the April 2020 estimates base and each July estimate from 2020 to 2026. The weights are 1, 2, 3 and so on in date order, so July 2026 counts eight times as much as the 2020 base. Weighting recent years more heavily lets the trend reflect the post-pandemic rebound in immigration and its recent slowdown without discarding the earlier years. Two alternatives, an unweighted (ordinary least squares) regression and extending each state's average annual change since 2020, move exactly the same seats.
[^2]: Jonathan R. Cervas and Bernard Grofman, "[The Unanticipated Effect of COVID-19 on House Apportionment](/publications/covid-house-apportionment/)," *Social Science Quarterly* 102, no. 5 (2021): 2432–2434, <https://doi.org/10.1111/ssqu.13058>.
