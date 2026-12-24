# SPDX-License-Identifier: GPL-3.0-or-later
# No warranty. Use official NWS guidance for safety decisions.
import unittest
from unittest.mock import AsyncMock, patch

from app.routers import model_lab as lab


class ModelLabTests(unittest.IsolatedAsyncioTestCase):
    def test_chunks(self):
        self.assertEqual(lab.window(0, 0), [(0, 0)])
        self.assertEqual(len(lab.window(150, 150)), 4)
        self.assertEqual(lab.window(1798, 1058), [(6, 11), (7, 11)])

    async def test_missing_snow_retries_both_layers(self):
        responses = [["old echo"], ValueError(), ["echo"], ["snow"]]
        with patch.object(lab, "field", AsyncMock(side_effect=responses)) as fetch:
            result = await lab.latest(300, 400)
            self.assertEqual(result["echo"], ["echo"])
            self.assertEqual(result["snow"], ["snow"])
            bases = [call.args[1] for call in fetch.await_args_list]
            self.assertEqual(bases[2], bases[3])
            self.assertNotEqual(bases[0], bases[2])
