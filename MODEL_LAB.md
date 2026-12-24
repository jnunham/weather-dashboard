# Model Lab

Open **Model Lab** from the browser home screen or dashboard, or bookmark `/?view=lab`. Change city in the top bar. Press Play or drag the slider to compare forecast hours. The panel uses the nearest HRRR grid point to your saved city. Times use your device’s time zone.

The map covers 101 × 101 cells on the native 3 km Lambert grid. The browser loads a decoder and bundled boundary data only when this page is opened. The server fetches at most four regional chunks per field for each candidate cycle from the [University of Utah HRRR archive](https://mesowest.utah.edu/html/hrrr/zarr_documentation/). It looks back up to six hours and refreshes every 15 minutes while the page is open. No API key is required.

- REFC is modeled composite reflectivity in dBZ. The 20 dBZ threshold summarizes hourly echoes and does not establish precipitation at the surface.
- ASNOW_acc_fcst is accumulated snowfall since initialization, converted from meters to inches. It can include hours already past. It does not measure current snow depth.
- The viewer uses overlapping forecast hours through F18. The local summary examines future samples, reports peak echo timing and gives the final run total. It uses deterministic rules, without an external AI service.

Guidance can be delayed or wrong. Use official NWS warnings for safety decisions.
